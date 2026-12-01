/*
 * Cria uma organização (tenant) com o primeiro ADMIN dela.
 *
 *   npm run org:create -- --name "Universidade X" --slug univ-x \
 *     --admin-email admin@univ-x.edu --admin-name "Admin" --admin-password 's3nh4-forte'
 *
 * Não há rota HTTP para isto de propósito: nenhum usuário de uma organização
 * deve poder criar outra. É operação de quem administra a instalação.
 */
import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

export interface CreateOrganizationInput {
  name: string;
  slug: string;
  adminEmail: string;
  adminName?: string;
  adminPassword: string;
}

/** Devolve a mensagem de erro, ou null se a entrada é válida. */
export function validateOrganizationInput(
  input: Partial<CreateOrganizationInput>,
): string | null {
  if (!input.name || !input.slug || !input.adminEmail || !input.adminPassword) {
    return 'Uso: --name <nome> --slug <slug> --admin-email <email> --admin-password <senha> [--admin-name <nome>]';
  }
  if (!/^[a-z0-9-]+$/.test(input.slug)) {
    return 'slug deve conter só letras minúsculas, números e hífen';
  }
  if (input.adminPassword.length < 6) {
    return 'A senha precisa de pelo menos 6 caracteres';
  }
  return null;
}

/** Cria a organização e o ADMIN dela numa única escrita. */
export async function createOrganization(
  prisma: PrismaClient,
  input: CreateOrganizationInput,
) {
  return prisma.organization.create({
    data: {
      name: input.name,
      slug: input.slug,
      users: {
        create: {
          email: input.adminEmail,
          name: input.adminName ?? 'Administrador',
          role: UserRole.ADMIN,
          password: await bcrypt.hash(input.adminPassword, 10),
        },
      },
    },
  });
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const input = {
    name: arg('name'),
    slug: arg('slug'),
    adminEmail: arg('admin-email'),
    adminName: arg('admin-name'),
    adminPassword: arg('admin-password'),
  };
  const error = validateOrganizationInput(input);
  if (error) {
    console.error(error);
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const org = await createOrganization(
      prisma,
      input as CreateOrganizationInput,
    );
    console.log(
      `Organização criada: ${org.name} (${org.slug}, id ${org.id}); ADMIN ${input.adminEmail}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

// Só roda como CLI; importado (ex.: test:provision) expõe as funções acima.
if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
