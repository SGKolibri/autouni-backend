/*
 * Monta o ambiente de teste remoto do ar-condicionado por IR: organização
 * isolada, ADMIN da pessoa que testa, prédio/andar/sala placeholders, nó ESP32
 * e o device do ar no canal IR. No fim imprime o bloco do config.h.
 *
 *   npm run test:provision -- --admin-email colega@exemplo.com --admin-password 's3nh4-forte'
 *
 * Opções (ou variáveis de ambiente):
 *   --api-url <url>          PROVISION_API_URL   padrão http://localhost:$PORT
 *   --admin-email <email>    TEST_ADMIN_EMAIL
 *   --admin-password <senha> TEST_ADMIN_PASSWORD
 *   --admin-name <nome>      TEST_ADMIN_NAME     padrão "Administrador"
 *   --rotate-credentials     gera senha nova para um nó que já existe
 *
 * Precisa do banco (DATABASE_URL) e da API no ar, já conectada ao broker. A
 * organização é criada direto no banco (não há rota HTTP para isso, ver
 * org:create); todo o resto passa pela API, para usar a mesma validação e o
 * mesmo provisionamento de credencial/ACL no broker que o painel usa.
 *
 * Pode rodar de novo: reaproveita o que já existe. A senha do nó só existe na
 * resposta de criação; se o nó já existia, ela só é reemitida com
 * --rotate-credentials, e isso invalida a senha gravada no ESP32.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import {
  createOrganization,
  validateOrganizationInput,
} from './create-organization';
import { orgPrefix } from '../../src/modules/mqtt/topics';

const ORG = { name: 'Casa de Teste IR', slug: 'casa-teste' };
const BUILDING = { name: 'Casa da Colega', location: 'A definir' };
const FLOOR = { number: 0, name: 'Térreo' };
const ROOM = { name: 'Sala', type: 'OTHER' };
const NODE_NAME = 'ESP32 Teste IR';
// O slug (parte depois de `devices/`) tem que casar com o SLUG_IR do firmware.
const IR_SLUG = 'ac-teste';
const DEVICE = {
  name: 'Ar Condicionado Teste',
  // AC: a web e o app mostram o controle de temperatura (LIGHT mostraria dimmer).
  type: 'AC',
  channel: 'IR',
  mqttTopic: `devices/${IR_SLUG}`,
};

interface NodeCredentials {
  username: string;
  password: string;
  brokerUrl: string | null;
  topicPrefix: string;
  lastWillTopic: string;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const flag = (name: string) => process.argv.includes(`--${name}`);

const step = (msg: string) => console.log(`• ${msg}`);

class Api {
  private token = '';

  constructor(private readonly baseUrl: string) {}

  async login(email: string, password: string, organization: string) {
    const res = await this.request<{ accessToken: string }>(
      'POST',
      '/auth/login',
      { email, password, organization },
    );
    this.token = res.accessToken;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new Error(
        `API inacessível em ${this.baseUrl} (${(err as Error).message}). ` +
          'Suba o backend ou informe --api-url.',
      );
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      const msg = data?.message ?? text;
      throw new Error(
        `${method} ${path} → ${res.status}: ${Array.isArray(msg) ? msg.join('; ') : msg}`,
      );
    }
    return data as T;
  }
}

/** `mqtts://host:8883` → valores do config.h. */
function brokerDefines(brokerUrl: string | null) {
  if (!brokerUrl) return null;
  const url = new URL(brokerUrl);
  const tls = url.protocol === 'mqtts:';
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : tls ? 8883 : 1883,
    tls,
  };
}

function printConfigBlock(
  credentials: Omit<NodeCredentials, 'password'> & { password: string | null },
) {
  const broker = brokerDefines(credentials.brokerUrl);
  const line = '─'.repeat(72);
  console.log(`\n${line}\nBloco para o config.h do firmware\n${line}`);
  if (broker) {
    console.log(`#define MQTT_HOST         "${broker.host}"`);
    console.log(`#define MQTT_PORT         ${broker.port}`);
    console.log(`#define MQTT_TLS          ${broker.tls ? 1 : 0}`);
  } else {
    console.log(
      '// MQTT_HOST/MQTT_PORT: a API não tem MQTT_PUBLIC_URL configurado; preencha à mão',
    );
  }
  console.log(`#define MQTT_USERNAME     "${credentials.username}"`);
  console.log(
    credentials.password
      ? `#define MQTT_PASSWORD     "${credentials.password}"`
      : '// MQTT_PASSWORD: não reemitida (o nó já existia). Rode com --rotate-credentials.',
  );
  console.log(`#define MQTT_TOPIC_PREFIX "${credentials.topicPrefix}"`);
  console.log(`#define ENABLE_IR         1`);
  console.log(`#define SLUG_IR           "${IR_SLUG}"`);
  console.log(line);
  if (credentials.password) {
    console.log(
      'A senha do nó NÃO fica guardada no backend: copie agora. Para emitir outra,\n' +
        'rode de novo com --rotate-credentials (a anterior deixa de valer).',
    );
  }
}

async function main() {
  const adminEmail = arg('admin-email') ?? process.env.TEST_ADMIN_EMAIL;
  const adminPassword =
    arg('admin-password') ?? process.env.TEST_ADMIN_PASSWORD;
  const adminName =
    arg('admin-name') ?? process.env.TEST_ADMIN_NAME ?? 'Administrador';
  const apiUrl = (
    arg('api-url') ??
    process.env.PROVISION_API_URL ??
    `http://localhost:${process.env.PORT ?? 3000}`
  ).replace(/\/+$/, '');
  const rotate = flag('rotate-credentials');

  const invalid = validateOrganizationInput({
    ...ORG,
    adminEmail,
    adminPassword,
  });
  if (invalid) {
    console.error(
      invalid.startsWith('Uso')
        ? 'Uso: npm run test:provision -- --admin-email <email> --admin-password <senha> ' +
            '[--admin-name <nome>] [--api-url <url>] [--rotate-credentials]'
        : invalid,
    );
    process.exit(1);
  }

  // Cliente sem a extensão de tenant: só leituras com organizationId explícito.
  const prisma = new PrismaClient();
  const api = new Api(apiUrl);
  try {
    // 1. Organização + ADMIN
    let org = await prisma.organization.findUnique({
      where: { slug: ORG.slug },
    });
    if (org) {
      step(`Organização ${ORG.slug} já existe (id ${org.id}); reaproveitando`);
      const admin = await prisma.user.findFirst({
        where: { organizationId: org.id, email: adminEmail },
      });
      if (!admin) {
        throw new Error(
          `${adminEmail} não é usuário de ${ORG.slug}. Use o e-mail do ADMIN dessa organização.`,
        );
      }
    } else {
      org = await createOrganization(prisma, {
        ...ORG,
        adminEmail: adminEmail!,
        adminName,
        adminPassword: adminPassword!,
      });
      step(`Organização criada: ${org.name} (${org.slug}, id ${org.id})`);
      step(`ADMIN criado: ${adminEmail}`);
    }

    await api.login(adminEmail!, adminPassword!, ORG.slug);
    step(`Login na API (${apiUrl}) como ${adminEmail}`);

    // 2. Device do ar, se já existir, ancora sala e nó
    let device = await prisma.device.findFirst({
      where: { organizationId: org.id, mqttTopic: DEVICE.mqttTopic },
    });

    // 3. Prédio → andar → sala
    let roomId = device?.roomId;
    if (roomId) {
      step('Device já existe; usando a sala dele');
    } else {
      let building = await prisma.building.findFirst({
        where: { organizationId: org.id, name: BUILDING.name },
      });
      if (!building) {
        building = await api.request('POST', '/buildings', BUILDING);
        step(`Prédio criado: ${BUILDING.name}`);
      }
      let floor = await prisma.floor.findFirst({
        where: {
          organizationId: org.id,
          buildingId: building!.id,
          number: FLOOR.number,
        },
      });
      if (!floor) {
        floor = await api.request('POST', '/floors', {
          buildingId: building!.id,
          ...FLOOR,
        });
        step(`Andar criado: ${FLOOR.name}`);
      }
      let room = await prisma.room.findFirst({
        where: {
          organizationId: org.id,
          floorId: floor!.id,
          name: ROOM.name,
        },
      });
      if (!room) {
        room = await api.request('POST', '/rooms', {
          floorId: floor!.id,
          ...ROOM,
        });
        step(`Sala criada: ${ROOM.name}`);
      }
      roomId = room!.id;
    }

    // 4. Nó ESP32 e a credencial MQTT dele
    let node = device?.nodeId
      ? await prisma.deviceNode.findUnique({ where: { id: device.nodeId } })
      : await prisma.deviceNode.findFirst({
          where: { organizationId: org.id, name: NODE_NAME },
        });
    let credentials: NodeCredentials | null = null;
    if (!node) {
      const res = await api.request<{
        node: { id: string; mqttUsername: string };
        credentials: NodeCredentials;
      }>('POST', '/nodes', { name: NODE_NAME, roomId });
      credentials = res.credentials;
      node = await prisma.deviceNode.findUnique({ where: { id: res.node.id } });
      step(`Nó criado: ${NODE_NAME} (${res.credentials.username})`);
    } else if (rotate) {
      const res = await api.request<{ credentials: NodeCredentials }>(
        'POST',
        `/nodes/${node.id}/rotate-credentials`,
      );
      credentials = res.credentials;
      step(`Nó já existe (${node.mqttUsername}); senha reemitida`);
    } else {
      step(
        `Nó já existe (${node.mqttUsername}); senha mantida (use --rotate-credentials para reemitir)`,
      );
    }

    // 5. Device do ar no canal IR, ligado ao nó e à sala
    if (!device) {
      device = await api.request('POST', '/devices', {
        ...DEVICE,
        room: ROOM.name,
        roomId,
        status: 'OFF',
        nodeId: node!.id,
      });
      step(`Device criado: ${DEVICE.name} (${DEVICE.mqttTopic}, canal IR)`);
    } else if (
      device.nodeId !== node!.id ||
      device.channel !== DEVICE.channel ||
      device.type !== DEVICE.type
    ) {
      await api.request('PUT', `/devices/${device.id}`, {
        nodeId: node!.id,
        channel: DEVICE.channel,
        type: DEVICE.type,
      });
      step(
        `Device ${DEVICE.mqttTopic} ajustado: nó, canal IR e tipo ${DEVICE.type}`,
      );
    } else {
      step(`Device ${DEVICE.mqttTopic} já existe e está ligado ao nó`);
    }

    // Garante a ACL no broker mesmo em reexecução (idempotente).
    await api.request('POST', `/nodes/${node!.id}/sync-acl`);
    step('ACL do nó sincronizada no broker');

    // Sem credencial nova a API não devolve brokerUrl; o prefixo segue a mesma regra.
    printConfigBlock(
      credentials ?? {
        username: node!.mqttUsername,
        password: null,
        brokerUrl: null,
        topicPrefix: orgPrefix(org.id),
        lastWillTopic: '',
      },
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(`\nFalhou: ${err.message}`);
  process.exit(1);
});
