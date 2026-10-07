FROM rabbitmq:3.13-management
RUN rabbitmq-plugins enable --offline rabbitmq_web_stomp rabbitmq_auth_backend_http
COPY rabbitmq.conf /etc/rabbitmq/conf.d/20-discordia.conf
