# Broker MQTT no Fly.io

Mosquitto 2.0.20 com o mesmo esquema do broker local (`../../mosquitto/`):
sem acesso anônimo, usuários e ACLs no plugin **dynamic-security**, geridos
pelo backend. Cada nó ESP32 recebe credencial própria pelo `POST /nodes` (ou
pelo `npm run test:provision`).

| Arquivo | Para quê |
|---|---|
| `Dockerfile` | `eclipse-mosquitto:2.0.20` + config + `init.sh` |
| `mosquitto.conf` | listener interno 1883, `allow_anonymous false`, dynamic-security |
| `init.sh` | na primeira subida cria o admin do broker a partir dos secrets (espelha `../../mosquitto/init.sh`) |
| `fly.toml` | serviço TCP público na **8883 com TLS**, volume em `/mosquitto/data` |
| `dynamic-security.example.json` | só referência do formato; não é usado |

## TLS e a CA que o ESP32 valida

O TLS é terminado pelo **proxy do Fly** (handler `tls` na 8883), com o
certificado `*.fly.dev`, emitido pela Let's Encrypt. Do proxy até o
Mosquitto é TCP simples na 1883, que não sai da máquina. Não há certificado
para gerenciar nem renovar.

Cadeia servida pela 8883 do `autouni-mqtt` (conferida em 01/12/2026):

```
*.fly.dev ← Let's Encrypt YE1 ← ISRG Root YE ← ISRG Root X2 ← ISRG Root X1
```

- **ESP32:** a ISRG Root X2 sozinha já valida a cadeia. A X1 também valida,
  porque a cadeia inclui a X2 assinada pela X1. O firmware (Task 5) embute as
  duas, para continuar funcionando se o Fly mudar a cadeia servida.
  Ele também tem que conectar pelo **hostname** `<app>.fly.dev`, nunca pelo IP,
  porque o proxy escolhe o certificado pelo SNI.
- **Backend (Node):** o Node já confia nas duas raízes, então basta
  `MQTT_URL=mqtts://...`, sem configurar CA.

Antes de gravar o firmware, confirme a cadeia do seu app:

```sh
openssl s_client -connect <app>.fly.dev:8883 -servername <app>.fly.dev </dev/null 2>/dev/null \
  | grep -E '^ *[0-9] s:|i:'
```

A última linha `i:` é a raiz que o ESP32 precisa ter. Se não for X1 nem X2,
o firmware precisa dessa raiz também.

## Subindo pela primeira vez

Comandos rodados de dentro deste diretório, com o `flyctl` logado
(`fly auth login`):

```sh
cd deploy/mqtt-fly

# 1. App. O nome é global no Fly; troque também o `app` no fly.toml.
fly apps create <app>

# 2. Volume na mesma região do fly.toml (gru = São Paulo). 1 GB sobra.
fly volumes create mqtt_data --region gru --size 1

# 3. Admin do broker = o usuário que o backend usa. Os MESMOS valores vão no
#    Render como MQTT_USERNAME / MQTT_PASSWORD.
fly secrets set MQTT_ADMIN_USERNAME=autouni-backend MQTT_ADMIN_PASSWORD='<senha forte>'
#    (gere com: openssl rand -base64 24)

# 4. IPv4 dedicado. O IPv4 compartilhado do Fly só atende HTTP/HTTPS
#    (80/443); MQTT na 8883 precisa de IP próprio. Muita rede doméstica não
#    tem IPv6, então não conte só com ele. É cobrado à parte.
fly ips allocate-v4

# 5. Deploy com uma única máquina: o volume pertence a ela, e dois brokers
#    não compartilhariam usuários.
fly deploy --ha=false
```

Confira:

```sh
fly logs                      # deve aparecer "mosquitto version 2.0.20 running"
fly ips list                  # v4 dedicado + v6

# Admin conectando por TLS (precisa do mosquitto-clients 2.x). Na porta 8883
# o mosquitto_sub já liga o TLS sozinho com as CAs do sistema: não precisa de
# opção nenhuma.
mosquitto_sub -h <app>.fly.dev -p 8883 \
  -u autouni-backend -P '<senha>' -t '$SYS/broker/version' -C 1
# Anônimo tem que ser recusado ("not authorised"):
mosquitto_sub -h <app>.fly.dev -p 8883 -t '#' -C 1

# Se quiser apontar a CA explicitamente, use o ARQUIVO do bundle:
#   Fedora/RHEL: --cafile /etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem
#   Debian/Ubuntu: --cafile /etc/ssl/certs/ca-certificates.crt
# `--capath /etc/ssl/certs` NÃO funciona no Fedora (a pasta não tem os
# certificados no formato que o --capath espera): a validação falha e o
# cliente mostra "Error: Protocol error".
```

## Hostname final

| Onde | Valor |
|---|---|
| Backend (Render) `MQTT_URL` | `mqtts://<app>.fly.dev:8883` |
| Backend (Render) `MQTT_PUBLIC_URL` | `mqtts://<app>.fly.dev:8883`. É o que o `POST /nodes` e o `test:provision` devolvem para o firmware. |
| Backend (Render) `MQTT_USERNAME` / `MQTT_PASSWORD` | os mesmos do `fly secrets` acima |
| Firmware `config.h` | `MQTT_HOST "<app>.fly.dev"`, `MQTT_PORT 8883`, `MQTT_TLS 1` |

## Operação

- **Deploys seguintes:** `fly deploy`. O volume mantém admin, nós e ACLs.
- **Os secrets só valem na primeira subida.** Mudar `MQTT_ADMIN_PASSWORD`
  depois não altera nada. Para trocar a senha do admin sem perder os nós:
  ```sh
  fly ssh console -C "mosquitto_ctrl -u autouni-backend -P '<antiga>' dynsec setClientPassword autouni-backend '<nova>'"
  fly secrets set MQTT_ADMIN_PASSWORD='<nova>'   # só para manter registrado
  ```
  e atualize `MQTT_PASSWORD` no Render.
- **Começar do zero:** `fly volumes destroy` + `fly volumes create` +
  `fly deploy`. Isso apaga todos os nós do broker, e o firmware precisa de
  credencial nova. `--rotate-credentials` não serve aqui, porque o nó não
  existe mais no broker. Em vez disso:
  1. Remova o nó pelo painel ou com `DELETE /nodes/:id`. O device fica, só
     perde o vínculo.
  2. Rode `npm run test:provision` de novo. Ele cria um nó novo e religa o
     `ac-teste` a ele.
- **Máquina sempre ligada:** `auto_stop_machines = "off"`, porque MQTT é
  conexão longa e o ESP32 e o backend cairiam se a máquina dormisse.
