#!/usr/bin/env bash
# Deploy de producción de Discordia (docker-compose.prod.yml). Ver README, "Deploy".
#
#   scripts/deploy.sh               actualiza los repos, rebuildea y espera healthy
#   scripts/deploy.sh --check       solo verificaciones: no hace pull ni toca contenedores
#   scripts/deploy.sh --timeout 900 segundos máximos de espera a que todo esté healthy
#
# Garantías:
#   - No despliega código viejo: hace pull de cada repo (deploy/branches.conf) y
#     rebuildea las imágenes (up --build), que guardan el commit en un label.
#   - Cualquier problema con los repos o el .env aborta ANTES de tocar contenedores.
#   - Nunca borra volúmenes: no usa `down -v`, `volume rm` ni `system prune`.
#
# Variables: DEPLOY_HEALTH_TIMEOUT (default 600), DEPLOY_LOG_LINES (default 80),
# DEPLOY_BRANCHES_FILE (default deploy/branches.conf).

set -euo pipefail

main() {
  INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  ROOT_DIR="$(dirname "$INFRA_DIR")"
  BRANCHES_FILE="${DEPLOY_BRANCHES_FILE:-$INFRA_DIR/deploy/branches.conf}"
  COMPOSE_FILE="docker-compose.prod.yml"
  ENV_FILE="$INFRA_DIR/.env"
  HEALTH_TIMEOUT="${DEPLOY_HEALTH_TIMEOUT:-600}"
  LOG_LINES="${DEPLOY_LOG_LINES:-80}"
  local mode=deploy
  local args=("$@")

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --check) mode=check ;;
      --timeout)
        [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || die "--timeout necesita una cantidad de segundos"
        HEALTH_TIMEOUT="$2"
        shift
        ;;
      -h | --help)
        sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
        return 0
        ;;
      *) die "opción desconocida: $1 (ver --help)" ;;
    esac
    shift
  done

  cd "$INFRA_DIR"
  command -v docker >/dev/null || die "no se encontró docker"
  docker compose version >/dev/null 2>&1 || die "no se encontró docker compose (v2)"
  [[ -f "$COMPOSE_FILE" ]] || die "no existe $INFRA_DIR/$COMPOSE_FILE"
  [[ -f "$ENV_FILE" ]] || die "no existe $ENV_FILE (copiar .env.prod.example y completarlo)"

  load_branches
  step "1/6 Verificando repos (rama y cambios locales)"
  check_repos

  if [[ "$mode" == check ]]; then
    step "Verificando .env y compose (sin pull)"
    check_env
    check_compose
    check_billing_configuration
    check_messaging_migrations
    check_billing_artifacts
    print_summary "check"
    info "Modo --check: no se hizo pull ni se tocaron contenedores."
    return 0
  fi

  step "2/6 Actualizando repos (git fetch + pull --ff-only)"
  pull_repos "${args[@]}"

  step "3/6 Verificando .env, compose y migraciones"
  check_env
  check_compose
  check_billing_configuration
  check_messaging_migrations
  check_billing_artifacts

  step "4/6 Build y up (docker compose up -d --build --remove-orphans)"
  export_revisions
  compose up -d --build --remove-orphans

  step "5/6 Esperando a que todos los servicios estén healthy (timeout ${HEALTH_TIMEOUT}s)"
  wait_healthy

  # A changed bind-mounted Caddyfile does not reload a running Caddy.
  compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
  compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile

  step "6/6 Verificando el commit de cada imagen"
  verify_revisions

  print_summary "deploy"
  if [[ ${#REVISION_WARNINGS[@]} -gt 0 ]]; then
    warn "Deploy terminado, pero hay imágenes con un commit distinto al del repo (ver arriba)."
  else
    info "Deploy terminado."
  fi
}

# --- Utilidades -----------------------------------------------------------------

info() { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[deploy] AVISO:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31m[deploy] ERROR:\033[0m %s\n' "$*" >&2
  exit 1
}

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

# Variable de entorno por repo con el commit: discordia-users -> GIT_SHA_USERS.
sha_var() {
  local name="${1#discordia-}"
  name="${name//-/_}"
  printf 'GIT_SHA_%s' "${name^^}"
}

# --- 1. Repos -------------------------------------------------------------------

REPOS=()
BRANCHES=()
SERVICES=()
PRESENT=()

load_branches() {
  [[ -f "$BRANCHES_FILE" ]] || die "no existe $BRANCHES_FILE"
  local repo branch services
  while read -r repo branch services; do
    [[ -z "$repo" || "$repo" == \#* ]] && continue
    [[ -n "$branch" ]] || die "$BRANCHES_FILE: falta la rama de $repo"
    REPOS+=("$repo")
    BRANCHES+=("$branch")
    SERVICES+=("${services:--}")
  done <"$BRANCHES_FILE"
  [[ ${#REPOS[@]} -gt 0 ]] || die "$BRANCHES_FILE no tiene repos"
}

check_repos() {
  local i dir current dirty problems=()
  for i in "${!REPOS[@]}"; do
    dir="$ROOT_DIR/${REPOS[$i]}"
    PRESENT[i]=yes
    if [[ ! -d "$dir/.git" ]]; then
      if [[ "${SERVICES[$i]}" == "-" ]]; then
        warn "${REPOS[$i]} no está clonado en $ROOT_DIR: se saltea (no se despliega desde acá)."
        PRESENT[i]=no
        continue
      fi
      problems+=("${REPOS[$i]}: no está clonado en $dir")
      continue
    fi
    current="$(git -C "$dir" symbolic-ref --short -q HEAD || true)"
    if [[ "$current" != "${BRANCHES[$i]}" ]]; then
      problems+=("${REPOS[$i]}: está en '${current:-HEAD detached}' y se despliega '${BRANCHES[$i]}'")
    fi
    dirty="$(git -C "$dir" status --porcelain --untracked-files=no)"
    if [[ -n "$dirty" ]]; then
      problems+=("${REPOS[$i]}: tiene cambios locales sin commitear:"$'\n'"$(sed 's/^/      /' <<<"$dirty")")
    fi
    info "${REPOS[$i]}: ${current:-?} @ $(git -C "$dir" rev-parse --short HEAD)"
  done
  if [[ ${#problems[@]} -gt 0 ]]; then
    printf '  - %s\n' "${problems[@]}" >&2
    die "repos en un estado que no se puede desplegar; no se tocó nada."
  fi
}

pull_repos() {
  local i dir before after script_before script_after
  script_before="$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)"
  for i in "${!REPOS[@]}"; do
    [[ "${PRESENT[$i]}" == yes ]] || continue
    dir="$ROOT_DIR/${REPOS[$i]}"
    before="$(git -C "$dir" rev-parse --short HEAD)"
    git -C "$dir" fetch --quiet origin "${BRANCHES[$i]}" ||
      die "${REPOS[$i]}: falló git fetch; no se tocaron contenedores."
    git -C "$dir" pull --ff-only --quiet origin "${BRANCHES[$i]}" ||
      die "${REPOS[$i]}: no se pudo hacer pull --ff-only (¿historia divergente?); no se tocaron contenedores."
    after="$(git -C "$dir" rev-parse --short HEAD)"
    if [[ "$before" == "$after" ]]; then
      info "${REPOS[$i]}: al día ($after)"
    else
      info "${REPOS[$i]}: $before -> $after"
    fi
  done

  # Si el pull de infra trajo otro deploy.sh, se corre el nuevo (una sola vez).
  script_after="$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)"
  if [[ "$script_before" != "$script_after" && -z "${DEPLOY_REEXECUTED:-}" ]]; then
    info "deploy.sh cambió con el pull de discordia-infra: se ejecuta la versión nueva."
    DEPLOY_REEXECUTED=1 exec "${BASH_SOURCE[0]}" "$@"
  fi
}

# --- 3. .env, compose y migraciones -----------------------------------------------

# Valor de una variable como la ve compose: el entorno del shell gana sobre .env.
env_value() {
  local name="$1" line
  if [[ -n "${!name+x}" ]]; then
    printf '%s' "${!name}"
    return
  fi
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}=" "$ENV_FILE" | tail -n1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  printf '%s' "$line"
}

check_env() {
  local refs name required=() optional=() empty_required=() empty_optional=() placeholders
  # ${VAR} y ${VAR:?..} son requeridas; ${VAR:-..} opcionales. Caddy: {$VAR}.
  refs="$(grep -ohE '\$\{[A-Z_][A-Z0-9_]*(:?[-?][^}]*)?\}' "$COMPOSE_FILE" || true)"
  while read -r name; do
    [[ -z "$name" || "$name" == GIT_SHA_* ]] && continue
    if grep -qE "\\\$\\{${name}(\\}|:?\\?)" <<<"$refs"; then
      required+=("$name")
    else
      optional+=("$name")
    fi
  done < <(sed -E 's/^\$\{([A-Z0-9_]+).*/\1/' <<<"$refs" | sort -u)
  while read -r name; do
    [[ -n "$name" ]] && required+=("$name")
  done < <(grep -ohE '\{\$[A-Z_][A-Z0-9_]*\}' Caddyfile 2>/dev/null | tr -d '{$}' | sort -u)

  for name in "${required[@]}"; do
    [[ -n "$(env_value "$name")" ]] || empty_required+=("$name")
  done
  for name in "${optional[@]}"; do
    [[ -n "$(env_value "$name")" ]] || empty_optional+=("$name")
  done

  placeholders="$(grep -nE '^[^#]*=.*CHANGE_ME' "$ENV_FILE" | sed -E 's/^([0-9]+):([A-Z0-9_]+)=.*/\2 (línea \1)/' || true)"
  if [[ -n "$placeholders" ]]; then
    sed 's/^/  - /' <<<"$placeholders" >&2
    die ".env todavía tiene valores CHANGE_ME; completarlos antes de desplegar."
  fi
  if [[ ${#empty_required[@]} -gt 0 ]]; then
    warn "variables que el compose espera y están vacías en .env: ${empty_required[*]}"
  else
    info "todas las variables requeridas por el compose tienen valor."
  fi
  if [[ ${#empty_optional[@]} -gt 0 ]]; then
    info "opcionales vacías (funcionalidad deshabilitada): ${empty_optional[*]}"
  fi
}

check_compose() {
  compose config --quiet || die "docker compose config falló; no se tocaron contenedores."
  local declared listed i svc
  declared="$(compose --profile '*' config --services)"
  for i in "${!REPOS[@]}"; do
    [[ "${SERVICES[$i]}" == "-" ]] && continue
    for svc in ${SERVICES[$i]}; do
      grep -qxF "$svc" <<<"$declared" ||
        die "$BRANCHES_FILE: el servicio '$svc' de ${REPOS[$i]} no existe en $COMPOSE_FILE"
    done
  done
  ACTIVE_SERVICES="$(compose config --services)"
  listed="$(tr '\n' ' ' <<<"$ACTIVE_SERVICES")"
  info "servicios a levantar: $listed"
}

# messaging crea su schema y aplica sus migraciones de Cassandra al arrancar
# (ya no existe messaging-migrate). Una versión sin ese runner arrancaría sin schema.
check_messaging_migrations() {
  local dir="$ROOT_DIR/discordia-messaging"
  [[ -d "$dir/.git" ]] || return 0
  [[ -d "$dir/db/migrations" && -d "$dir/src/migrations" ]] ||
    die "discordia-messaging ($(git -C "$dir" rev-parse --short HEAD)) no aplica sus migraciones de Cassandra al arrancar (falta db/migrations). Mergear feat/cassandra-migrations antes de desplegar esta versión de infra."
}

# --- 4-6. Build, salud y commits -------------------------------------------------

check_billing_configuration() {
  check_staff_points_configuration
  local url secret collector live back
  url="$(env_value BILLING_DATABASE_URL)"
  # Never let a typo run Billing migrations as the PostgreSQL administrator or
  # against another database. Password interpolation in .env remains supported.
  [[ "$url" =~ ^postgres(ql)?://billing:[^/@[:space:]]+@postgres:5432/discordia_billing(\?.*)?$ ]] ||
    die "BILLING_DATABASE_URL debe usar billing@postgres:5432/discordia_billing (password percent-encoded)."
  secret="$(env_value BILLING_MERCADOPAGO_NOTIFICATIONS_SECRET)"
  [[ ${#secret} -ge 32 && ! "$secret" =~ [[:space:]] ]] ||
    die "el secret HMAC de Billing debe tener al menos 32 caracteres sin espacios."
  collector="$(env_value BILLING_MERCADOPAGO_COLLECTOR_ID)"
  [[ "$collector" =~ ^[0-9]{1,30}$ ]] || die "el collector ID de Billing debe ser numérico."
  live="$(env_value BILLING_MERCADOPAGO_LIVE_MODE)"
  [[ "$live" == true || "$live" == false ]] || die "BILLING_MERCADOPAGO_LIVE_MODE debe ser true o false."
  back="$(env_value BILLING_MERCADOPAGO_BACK_URL)"
  [[ "$back" == https://* && ! "$back" =~ [[:space:]] ]] || die "el retorno de Billing debe ser HTTPS."
  local enabled="$(env_value BILLING_POINTS_ENABLED)" value key
  [[ -z "$enabled" || "$enabled" == false || "$enabled" == true ]] || die "BILLING_POINTS_ENABLED debe ser true o false."
  if [[ "$enabled" == true ]]; then
    for key in ACCESS_TOKEN NOTIFICATIONS_SECRET COLLECTOR_ID APPLICATION_ID LIVE_MODE BACK_URL; do
      value="$(env_value "BILLING_MERCADOPAGO_POINTS_$key")"
      [[ -n "$value" && ! "$value" =~ [[:space:]] ]] || die "falta configuración válida de Puntos: $key (sin valores en logs)."
      case "$key" in
        ACCESS_TOKEN) [[ "$value" != "$(env_value BILLING_MERCADOPAGO_ACCESS_TOKEN)" ]] || die "Puntos y Premium requieren tokens independientes." ;;
        NOTIFICATIONS_SECRET) [[ ${#value} -ge 32 && "$value" != "$secret" ]] || die "Puntos requiere HMAC propio de al menos 32 caracteres." ;;
        COLLECTOR_ID|APPLICATION_ID) [[ "$value" =~ ^[0-9]{1,30}$ ]] || die "ID de Puntos inválido: $key." ;;
        LIVE_MODE) [[ "$value" == true || "$value" == false ]] || die "LIVE_MODE de Puntos debe ser explícito." ;;
        BACK_URL) [[ "$value" == https://* ]] || die "el retorno de Puntos debe ser HTTPS." ;;
      esac
    done
    value="$(env_value BILLING_POINTS_CHECKOUT_ENABLED)"
    [[ -z "$value" || "$value" == true || "$value" == false ]] || die "BILLING_POINTS_CHECKOUT_ENABLED inválido."
  fi
  [[ "$(env_value POINTS_CLI_ALLOW_WRITES)" != true ]] || die "No habilitar POINTS_CLI_ALLOW_WRITES en producción."
}

# Feature-specific checks: no values or secret material in errors.
check_staff_points_configuration() {
  local enabled token jwt value name maximum
  enabled="$(env_value BILLING_STAFF_POINTS_ENABLED)"
  [[ -z "$enabled" || "$enabled" == true || "$enabled" == false ]] ||
    die "BILLING_STAFF_POINTS_ENABLED debe ser true o false."
  for name in STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS; do
    maximum=10000
    [[ "$name" != *_WINDOW_SECONDS ]] || maximum=86400
    value="$(env_value "$name")"
    if [[ -n "$value" ]]; then
      [[ "$value" =~ ^[1-9][0-9]{0,4}$ ]] && ((10#$value <= maximum)) ||
        die "$name debe ser un entero positivo dentro del rango permitido."
    fi
  done
  [[ "$enabled" == true ]] || return 0
  token="$(env_value INTERNAL_SERVICE_TOKEN)"
  jwt="$(env_value JWT_SECRET)"
  if [[ -n "$token" ]]; then
    [[ ${#token} -ge 32 && ! "$token" =~ [[:space:]] ]] ||
      die "INTERNAL_SERVICE_TOKEN configurado requiere al menos 32 caracteres sin espacios para ajustes staff."
  fi
  [[ ${#jwt} -ge 32 ]] || die "JWT_SECRET requiere al menos 32 caracteres para ajustes staff."
  value="$(env_value BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA)"
  if [[ -n "$value" ]]; then
    [[ "$value" =~ ^[1-9][0-9]{0,9}$ ]] && ((10#$value <= 2147483647)) ||
      die "BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA debe estar entre 1 y 2147483647."
  fi
  value="$(env_value BILLING_STAFF_POINTS_USERS_TIMEOUT_MS)"
  if [[ -n "$value" ]]; then
    [[ "$value" =~ ^[1-9][0-9]{0,4}$ ]] && ((10#$value <= 10000)) ||
      die "BILLING_STAFF_POINTS_USERS_TIMEOUT_MS debe estar entre 1 y 10000."
  fi
}

check_billing_artifacts() {
  local dir="$ROOT_DIR/discordia-billing" gateway="$ROOT_DIR/discordia-gateway"
  [[ -f "$dir/Dockerfile" && -d "$dir/prisma/migrations" && -f "$dir/src/seed.ts" ]] ||
    die "discordia-billing: faltan Dockerfile, migraciones o seed; no se tocaron contenedores."
  grep -qiE '^FROM .* AS migrations$' "$dir/Dockerfile" ||
    die "discordia-billing: falta el target migrations del Dockerfile."
  [[ -f scripts/provision-billing-db.sh ]] || die "falta el aprovisionamiento de Billing."
  grep -q 'BILLING_SERVICE_URL' "$gateway/src/config.ts" &&
    grep -q 'billingProxy' "$gateway/src/app.ts" ||
    die "el Gateway seleccionado no integra Billing; publicar su proxy en la rama de deploy antes de continuar."
  [[ -f scripts/start-billing.sh ]] || die "falta el arranque seguro de Billing."
  # Disabled Points must not prevent deploying the existing Premium integration.
  # Enabling even just payment verification requires the complete Points release.
  if [[ "$(env_value BILLING_POINTS_ENABLED)" == true ]]; then
    [[ -f "$dir/src/modules/points/payments.service.ts" && -f "$dir/src/modules/points/public.controller.ts" ]] &&
      grep -q 'points-max' "$dir/src/modules/points/seed.ts" &&
      grep -q 'seedPointPackages' "$dir/src/bootstrap.ts" &&
      grep -q 'billing-point-purchases' "$gateway/src/app.ts" &&
      [[ -f "$gateway/src/pointPurchaseRateLimit.config.ts" ]] ||
      die "Billing/Gateway de deploy no contienen catálogo automático, pagos y rate limiting de Puntos; integrar los commits antes de desplegar."
  fi
  if [[ "$(env_value BILLING_STAFF_POINTS_ENABLED)" == true ]]; then
    [[ -f "$dir/src/modules/staff-points/staff-points.controller.ts" ]] &&
      grep -q 'staffPoints' "$dir/src/bootstrap.ts" &&
      [[ -f "$gateway/src/routes/billingStaff.ts" && -f "$gateway/src/middleware/staffSession.ts" ]] &&
      grep -q 'billingStaffRouter' "$gateway/src/app.ts" &&
      [[ -f "$gateway/src/staffPointAdjustmentRateLimit.config.ts" ]] &&
      [[ -f "$ROOT_DIR/discordia-users/app/api/internal_billing.py" ]] &&
      grep -q 'include_router(router_internal_billing)' "$ROOT_DIR/discordia-users/app/main.py" ||
      die "Billing/Users/Gateway seleccionados no contienen el contrato y seguridad de ajustes staff; integrar los commits antes de desplegar."
  fi
}

export_revisions() {
  local i var
  for i in "${!REPOS[@]}"; do
    [[ "${PRESENT[$i]}" == yes ]] || continue
    var="$(sha_var "${REPOS[$i]}")"
    export "$var=$(git -C "$ROOT_DIR/${REPOS[$i]}" rev-parse HEAD)"
  done
}

# Estado de un servicio en una línea: "<ok|pending|failed> <detalle>".
service_state() {
  local svc="$1" cid status health exit_code restart
  cid="$(compose ps -a -q "$svc" 2>/dev/null | head -n1)"
  if [[ -z "$cid" ]]; then
    echo "pending sin-contenedor"
    return
  fi
  read -r status health exit_code restart < <(docker inspect -f \
    '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.ExitCode}} {{.HostConfig.RestartPolicy.Name}}' "$cid")
  case "$status" in
    running)
      if [[ "$health" == healthy || "$health" == none ]]; then
        echo "ok running/$health"
      else
        echo "pending running/$health"
      fi
      ;;
    exited)
      # Jobs de una sola vez (migrate, backfill): terminar con 0 es lo esperado.
      if [[ "$exit_code" == 0 ]]; then
        echo "ok exited(0)"
      elif [[ "$restart" == on-failure ]]; then
        echo "pending exited($exit_code)"
      else
        echo "failed exited($exit_code)"
      fi
      ;;
    restarting | created) echo "pending $status" ;;
    *) echo "failed $status" ;;
  esac
}

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) next_report=$SECONDS
  local svc state detail pending failed
  while true; do
    pending=()
    failed=()
    for svc in $ACTIVE_SERVICES; do
      read -r state detail < <(service_state "$svc")
      case "$state" in
        ok) ;;
        pending) pending+=("$svc ($detail)") ;;
        *) failed+=("$svc ($detail)") ;;
      esac
    done
    if [[ ${#failed[@]} -eq 0 && ${#pending[@]} -eq 0 ]]; then
      info "todos los servicios están healthy (o terminaron bien)."
      return
    fi
    if [[ ${#failed[@]} -gt 0 || $SECONDS -ge $deadline ]]; then
      [[ ${#failed[@]} -gt 0 ]] && warn "fallaron: ${failed[*]}"
      if [[ ${#pending[@]} -gt 0 ]]; then
        if [[ $SECONDS -ge $deadline ]]; then
          warn "no llegaron a healthy en ${HEALTH_TIMEOUT}s: ${pending[*]}"
        else
          warn "todavía sin terminar: ${pending[*]}"
        fi
      fi
      for svc in "${failed[@]}" "${pending[@]}"; do
        svc="${svc%% *}"
        printf '\n\033[1;31m--- últimos %s logs de %s ---\033[0m\n' "$LOG_LINES" "$svc" >&2
        compose logs --no-color --tail "$LOG_LINES" "$svc" >&2 || true
      done
      die "el deploy no quedó sano. Los contenedores siguen como están (nada se borró)."
    fi
    if [[ $SECONDS -ge $next_report ]]; then
      info "esperando: ${pending[*]}"
      next_report=$((SECONDS + 15))
    fi
    sleep 3
  done
}

REVISION_WARNINGS=()

verify_revisions() {
  local i svc head cid label
  for i in "${!REPOS[@]}"; do
    [[ "${PRESENT[$i]}" == yes && "${SERVICES[$i]}" != "-" ]] || continue
    head="$(git -C "$ROOT_DIR/${REPOS[$i]}" rev-parse HEAD)"
    for svc in ${SERVICES[$i]}; do
      grep -qxF "$svc" <<<"$ACTIVE_SERVICES" || continue
      cid="$(compose ps -a -q "$svc" | head -n1)"
      [[ -n "$cid" ]] || continue
      label="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$cid")"
      if [[ "$label" != "$head" ]]; then
        REVISION_WARNINGS+=("$svc")
        warn "$svc corre la imagen de ${label:-<sin label>} pero ${REPOS[$i]} está en ${head:0:12}."
      fi
    done
  done
  [[ ${#REVISION_WARNINGS[@]} -gt 0 ]] || info "cada imagen corresponde al HEAD de su repo."
}

print_summary() {
  local i dir commit note
  step "Resumen ($1)"
  printf '%-25s %-29s %-10s %s\n' REPO RAMA COMMIT DESPLIEGUE
  for i in "${!REPOS[@]}"; do
    dir="$ROOT_DIR/${REPOS[$i]}"
    if [[ "${PRESENT[$i]}" != yes ]]; then
      printf '%-25s %-29s %-10s %s\n' "${REPOS[$i]}" "${BRANCHES[$i]}" "-" "no clonado; no se despliega desde acá"
      continue
    fi
    commit="$(git -C "$dir" rev-parse --short HEAD)"
    if [[ "${SERVICES[$i]}" == "-" ]]; then
      note="no se despliega desde este compose (fronts: Cloudflare Pages)"
    elif [[ -n "${ACTIVE_SERVICES:-}" ]] && ! grep -qxF "${SERVICES[$i]%% *}" <<<"$ACTIVE_SERVICES"; then
      note="perfil inactivo: ${SERVICES[$i]}"
    else
      note="${SERVICES[$i]}"
    fi
    printf '%-25s %-29s %-10s %s\n' "${REPOS[$i]}" "${BRANCHES[$i]}" "$commit" "$note"
  done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
