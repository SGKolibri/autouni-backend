/*
 * Prepara o teste do ESP32 na sala I102 do campus, na organização padrão
 * (`default`): Bloco I → Térreo → I102, um nó ESP32 com credencial própria no
 * broker, o ar-condicionado no canal IR (ligado ao nó) e o projetor só
 * cadastrado (sem nó: o firmware ainda não controla projetor). No fim imprime o
 * bloco do config.h.
 *
 *   npm run lab:provision -- --admin-email <email> --admin-password '<senha>'
 *
 * Opções (ou variáveis de ambiente):
 *   --api-url <url>          PROVISION_API_URL   padrão http://localhost:$PORT
 *   --admin-email <email>    LAB_ADMIN_EMAIL     ADMIN/ROOT da org default
 *   --admin-password <senha> LAB_ADMIN_PASSWORD
 *   --rotate-credentials     gera senha nova para um nó que já existe
 *
 * Mesma abordagem do test:provision: o banco (DATABASE_URL) só é lido para
 * achar o que já existe; tudo é criado pela API, para a credencial e a ACL do
 * nó serem provisionadas no broker como pelo painel. Pode rodar de novo.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { orgPrefix } from '../../src/modules/mqtt/topics';

const ORG_SLUG = 'default';
const BUILDING = { name: 'Bloco I', location: 'Campus' };
// Mesma convenção do seed: Térreo é o andar 1 (A101, B101...).
const FLOOR = { number: 1, name: 'Térreo' };
const ROOM = { name: 'I102', type: 'CLASSROOM' };
const NODE_NAME = 'ESP32 Lab I102';
// Os slugs (parte depois de `devices/`) têm que casar com o config.h.
const IR_SLUG = 'ac-i102';
const DEVICES = [
  {
    name: 'Ar Condicionado I102',
    type: 'AC',
    channel: 'IR' as string | null,
    mqttTopic: `devices/${IR_SLUG}`,
    onNode: true,
  },
  {
    // Só cadastrado: aparece na sala, mas nenhum nó o controla.
    name: 'Projetor I102',
    type: 'PROJECTOR',
    channel: null as string | null,
    mqttTopic: 'devices/projector-i102',
    onNode: false,
  },
];

interface NodeCredentials {
  username: string;
  password: string;
  brokerUrl: string | null;
  topicPrefix: string;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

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

function printConfigBlock(c: {
  username: string;
  password: string | null;
  brokerUrl: string | null;
  topicPrefix: string;
}) {
  const line = '─'.repeat(72);
  console.log(`\n${line}\nBloco para o config.h do firmware (I102)\n${line}`);
  if (c.brokerUrl) {
    const url = new URL(c.brokerUrl);
    const tls = url.protocol === 'mqtts:';
    console.log(`#define MQTT_HOST         "${url.hostname}"`);
    console.log(`#define MQTT_PORT         ${url.port || (tls ? 8883 : 1883)}`);
    console.log(`#define MQTT_TLS          ${tls ? 1 : 0}`);
  } else {
    console.log(
      '// MQTT_HOST/PORT/TLS: já estão no config.lab-i102.example.h (Fly, 8883, TLS 1)',
    );
  }
  console.log(`#define MQTT_USERNAME     "${c.username}"`);
  console.log(
    c.password
      ? `#define MQTT_PASSWORD     "${c.password}"`
      : '// MQTT_PASSWORD: não reemitida (o nó já existia). Rode com --rotate-credentials.',
  );
  console.log(`#define MQTT_TOPIC_PREFIX "${c.topicPrefix}"`);
  console.log(`#define SLUG_IR           "${IR_SLUG}"`);
  console.log(line);
  if (c.password) {
    console.log(
      'A senha do nó NÃO fica guardada no backend: copie agora. Para emitir outra,\n' +
        'rode de novo com --rotate-credentials (a anterior deixa de valer).',
    );
  }
}

async function main() {
  const email = arg('admin-email') ?? process.env.LAB_ADMIN_EMAIL;
  const password = arg('admin-password') ?? process.env.LAB_ADMIN_PASSWORD;
  const apiUrl = (
    arg('api-url') ??
    process.env.PROVISION_API_URL ??
    `http://localhost:${process.env.PORT ?? 3000}`
  ).replace(/\/+$/, '');
  const rotate = process.argv.includes('--rotate-credentials');

  if (!email || !password) {
    console.error(
      'Uso: npm run lab:provision -- --admin-email <email> --admin-password <senha> ' +
        '[--api-url <url>] [--rotate-credentials]',
    );
    process.exit(1);
  }

  const prisma = new PrismaClient();
  const api = new Api(apiUrl);
  try {
    const org = await prisma.organization.findUnique({
      where: { slug: ORG_SLUG },
    });
    if (!org) throw new Error(`Organização ${ORG_SLUG} não existe neste banco`);

    await api.login(email, password, ORG_SLUG);
    step(`Login na API (${apiUrl}) como ${email}, org ${ORG_SLUG}`);

    // 1. Bloco I → Térreo → I102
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
      where: { organizationId: org.id, floorId: floor!.id, name: ROOM.name },
    });
    if (!room) {
      room = await api.request('POST', '/rooms', {
        floorId: floor!.id,
        ...ROOM,
      });
      step(`Sala criada: ${ROOM.name}`);
    } else {
      step(`Sala ${ROOM.name} já existe; reaproveitando`);
    }
    const roomId = room!.id;

    // 2. Nó ESP32 e a credencial MQTT dele
    let node = await prisma.deviceNode.findFirst({
      where: { organizationId: org.id, name: NODE_NAME },
    });
    let credentials: NodeCredentials | null = null;
    if (!node) {
      const res = await api.request<{
        node: { id: string };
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

    // 3. Ar (IR, no nó) e projetor (só cadastrado)
    for (const d of DEVICES) {
      const nodeId = d.onNode ? node!.id : null;
      const existing = await prisma.device.findFirst({
        where: { organizationId: org.id, mqttTopic: d.mqttTopic },
      });
      if (!existing) {
        await api.request('POST', '/devices', {
          name: d.name,
          type: d.type,
          mqttTopic: d.mqttTopic,
          room: ROOM.name,
          roomId,
          status: 'OFF',
          ...(d.channel ? { channel: d.channel } : {}),
          ...(nodeId ? { nodeId } : {}),
        });
        step(`Device criado: ${d.name} (${d.mqttTopic})`);
      } else if (
        existing.roomId !== roomId ||
        existing.type !== d.type ||
        (d.onNode &&
          (existing.nodeId !== nodeId || existing.channel !== d.channel))
      ) {
        await api.request('PUT', `/devices/${existing.id}`, {
          roomId,
          type: d.type,
          ...(d.onNode ? { nodeId, channel: d.channel } : {}),
        });
        step(
          `Device ${d.mqttTopic} ajustado (sala, tipo${d.onNode ? ', nó e canal' : ''})`,
        );
      } else {
        step(`Device ${d.mqttTopic} já existe e está correto`);
      }
    }

    await api.request('POST', `/nodes/${node!.id}/sync-acl`);
    step('ACL do nó sincronizada no broker');

    printConfigBlock(
      credentials ?? {
        username: node!.mqttUsername,
        password: null,
        brokerUrl: null,
        topicPrefix: orgPrefix(org.id),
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
