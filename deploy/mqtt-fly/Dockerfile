# Versão fixa: o caminho do plugin dynamic-security faz parte do contrato
# (mesma imagem do docker-compose.yml local).
FROM eclipse-mosquitto:2.0.20

COPY mosquitto.conf /mosquitto/config/mosquitto.conf
COPY --chmod=755 init.sh /mosquitto/init.sh

EXPOSE 1883
ENTRYPOINT ["/bin/sh", "/mosquitto/init.sh"]
