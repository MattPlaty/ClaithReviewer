import { execFile, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";

const runFile = promisify(execFile);
const instanceConnectionName = "conductor-482512:europe-west2:cliath-dev-postgres-private";
const databaseName = "cliath";
const databaseUser = "postgres";
const proxyHost = "127.0.0.1";
const proxyPort = 5432;
const passwordVariable = "CLIATH_MIGRATION_DB_PASSWORD";
const proxyReadinessTimeoutMs = 120_000;

function redactPassword(output, password) {
  if (!password) {
    return output;
  }

  return output.replaceAll(encodeURIComponent(password), "[redacted]")
    .replaceAll(password, "[redacted]");
}

async function waitForProxy(proxy) {
  // Direct VPC routing can take time to become reachable on a cold start.
  const deadline = Date.now() + proxyReadinessTimeoutMs;

  while (Date.now() < deadline) {
    if (!proxy.pid || proxy.exitCode !== null || proxy.signalCode !== null) {
      throw new Error("The Cloud SQL Auth Proxy stopped before it was ready.");
    }

    const ready = await fetch("http://127.0.0.1:9090/readiness", {
      signal: AbortSignal.timeout(5_000),
    }).then((response) => response.ok, () => false);

    if (ready) {
      return;
    }

    await delay(500);
  }

  throw new Error("The Cloud SQL Auth Proxy did not become ready within two minutes.");
}

async function verifyDatabase(password) {
  const connection = new pg.Client({
    host: proxyHost,
    port: proxyPort,
    database: databaseName,
    user: databaseUser,
    password,
    ssl: false,
    connectionTimeoutMillis: 5_000,
  });

  try {
    await connection.connect();
    const result = await connection.query(
      "SELECT current_database() AS database_name, current_user AS login_name",
    );
    const identity = result.rows[0];

    if (identity?.database_name !== databaseName || identity?.login_name !== databaseUser) {
      throw new Error("The connection returned an unexpected database or PostgreSQL user.");
    }

    console.log(`Connected to ${instanceConnectionName}, database ${databaseName}, as ${databaseUser}.`);
  } finally {
    await connection.end();
  }
}

async function deployMigrations(environment, password) {
  // The loopback connection stays inside the container. The proxy encrypts
  // the connection from the container to the private Cloud SQL instance.
  const databaseUrl = `postgresql://${databaseUser}:${encodeURIComponent(password)}`
    + `@${proxyHost}:${proxyPort}/${databaseName}?schema=public&sslmode=disable`;
  const prismaArguments = ["./node_modules/prisma/build/index.js", "migrate", "deploy"];
  const prismaOptions = { env: { ...environment, DATABASE_URL: databaseUrl } };

  try {
    const result = await runFile(process.execPath, prismaArguments, prismaOptions);
    process.stdout.write(redactPassword(result.stdout, password));
    process.stderr.write(redactPassword(result.stderr, password));
  } catch (error) {
    process.stdout.write(redactPassword(error.stdout ?? "", password));
    process.stderr.write(redactPassword(error.stderr ?? "", password));
    throw new Error("Prisma migrate deploy failed. See the job output above.");
  }
}

async function main() {
  const [action = "check", extraArgument] = process.argv.slice(2);

  if (extraArgument !== undefined || (action !== "check" && action !== "deploy")) {
    throw new Error("Choose either 'check' or 'deploy'.");
  }

  const password = process.env[passwordVariable];
  if (!password) {
    throw new Error(`Set the job's ${passwordVariable} secret binding.`);
  }

  const childEnvironment = { ...process.env };
  delete childEnvironment[passwordVariable];
  delete childEnvironment.DATABASE_URL;

  const proxy = spawn("/usr/local/bin/cloud-sql-proxy", [
    "--private-ip",
    "--health-check",
    `--address=${proxyHost}`,
    `--port=${proxyPort}`,
    "--http-address=127.0.0.1",
    "--http-port=9090",
    instanceConnectionName,
  ], { env: childEnvironment, stdio: "inherit" });
  proxy.on("error", (error) => console.error(error.message));

  try {
    await waitForProxy(proxy);
    await verifyDatabase(password);

    if (action === "deploy") {
      await deployMigrations(childEnvironment, password);
    }
  } finally {
    proxy.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(redactPassword(error.message, process.env[passwordVariable]));
  process.exitCode = 1;
});
