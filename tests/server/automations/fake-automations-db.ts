/**
 * In-memory stand-in for the Prisma calls the automations server module makes.
 * It matches `where` by plain equality (and `{ in: [...] }`), which is all
 * those calls use. Real query semantics are covered by the PostgreSQL suite
 * (tests/integration/automations-web.int.test.ts).
 */
type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

export interface FakeAutomationsDb {
  db: unknown;
  rules: Row[];
  channels: Row[];
  executions: Row[];
  auditEvents: Row[];
  /** Makes the next write fail like a database outage. */
  failNext(): void;
}

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (
      expected !== null &&
      typeof expected === "object" &&
      "in" in (expected as object)
    ) {
      return ((expected as { in: unknown[] }).in as unknown[]).includes(
        row[key],
      );
    }
    return row[key] === expected;
  });
}

export function createFakeAutomationsDb(): FakeAutomationsDb {
  const rules: Row[] = [];
  const channels: Row[] = [];
  const executions: Row[] = [];
  const auditEvents: Row[] = [];
  let seq = 0;
  let fail = false;
  const guard = () => {
    if (fail) {
      fail = false;
      throw new Error("connection refused: postgres://secret@host/db");
    }
  };
  const uniqueName = (row: Row, ignoreId?: unknown) => {
    const clash = rules.some(
      (r) =>
        r.communityId === row.communityId &&
        r.name === row.name &&
        r.id !== ignoreId,
    );
    if (clash) throw Object.assign(new Error("unique"), { code: "P2002" });
  };

  const db = {
    // Rolls every table back when the callback throws, like a real transaction.
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const tables = [rules, executions, auditEvents];
      const saved = tables.map((t) => t.map((row) => ({ ...row })));
      try {
        return await fn(db);
      } catch (error) {
        tables.forEach((t, i) => t.splice(0, t.length, ...saved[i]!));
        throw error;
      }
    },
    user: {
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({
        discordId: `discord_${where.id}`,
        username: where.id,
        displayName: null,
      }),
    },
    auditEvent: {
      create: async ({ data }: { data: Row }) => {
        guard();
        auditEvents.push({ id: `aud_${++seq}`, ...data });
        return { id: `aud_${seq}` };
      },
    },
    discordChannel: {
      findMany: async ({ where }: { where: Where }) =>
        channels.filter((c) => matches(c, where)),
    },
    automationRule: {
      findFirst: async ({ where }: { where: Where }) =>
        rules.find((r) => matches(r, where)) ?? null,
      count: async ({ where }: { where: Where }) =>
        rules.filter((r) => matches(r, where)).length,
      create: async ({ data }: { data: Row }) => {
        guard();
        uniqueName(data);
        const row = { id: `rule_${++seq}`, ...data };
        rules.push(row);
        return row;
      },
      updateMany: async ({ where, data }: { where: Where; data: Row }) => {
        guard();
        const hit = rules.filter((r) => matches(r, where));
        for (const row of hit) {
          uniqueName({ ...row, ...data }, row.id);
          Object.assign(row, data);
        }
        return { count: hit.length };
      },
      deleteMany: async ({ where }: { where: Where }) => {
        guard();
        const hit = rules.filter((r) => matches(r, where));
        for (const row of hit) {
          rules.splice(rules.indexOf(row), 1);
          for (let i = executions.length - 1; i >= 0; i--) {
            if (executions[i]!.ruleId === row.id) executions.splice(i, 1);
          }
        }
        return { count: hit.length };
      },
    },
    automationExecution: {
      findFirst: async ({ where }: { where: Where }) =>
        executions.find((e) => matches(e, where)) ?? null,
      updateMany: async ({ where, data }: { where: Where; data: Row }) => {
        guard();
        const hit = executions.filter((e) => matches(e, where));
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      },
    },
  };

  return {
    db,
    rules,
    channels,
    executions,
    auditEvents,
    failNext: () => {
      fail = true;
    },
  };
}
