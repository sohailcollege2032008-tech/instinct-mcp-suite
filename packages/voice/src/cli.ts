#!/usr/bin/env node
import { main } from "./index.js";
main().catch((err) => {
  process.stderr.write(String(err?.stack ?? err) + "\n");
  process.exit(1);
});
