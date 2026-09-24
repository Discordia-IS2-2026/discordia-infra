SELECT 'CREATE DATABASE discordia_servers OWNER discordia'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'discordia_servers')\gexec