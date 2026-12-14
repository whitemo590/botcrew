# @botcrew/sdk

Typed, dependency-free HTTP client for BotCrew's API.

```bash
npm install @botcrew/sdk
```

```ts
import { BotCrewClient } from "@botcrew/sdk";

const client = new BotCrewClient({
  baseUrl: "https://botcrew.example.com/api",
  token: process.env.BOTCREW_TOKEN,
});

const { job, plan } = await client.createJob({
  templateId: "tech-brief",
  topic: "Node.js 内置 SQLite",
});
const usage = await client.usage();
```

## Build

```bash
npm run build -w @botcrew/sdk          # ESM + .d.ts
npm publish -w @botcrew/sdk --access public
```

The package has no runtime dependency on the private protocol package; its response types are
declared locally so an npm consumer only needs this package.
