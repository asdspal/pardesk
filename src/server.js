import { buildApp } from "./app.js";

if (!process.versions.node.startsWith("24.")) {
  console.error(
    `ParDesk requires Node 24.x; current runtime is ${process.versions.node}`,
  );
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";
const app = buildApp({
  databasePath: process.env.DATABASE_PATH || ":memory:",
  logger: true,
});

app.listen({ port, host }).catch((error) => {
  console.error(error);
  process.exit(1);
});
