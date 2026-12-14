/**
 * One explicit test entry instead of a glob: `node --test` and Windows shells disagree about
 * which files a pattern means, and a test suite that silently runs zero files is worse than none.
 */
import "./../packages/protocol/test/peer.test.ts";
import "./../packages/policy/test/grants.test.ts";
import "./../packages/runtime/test/permit.test.ts";
import "./../packages/runtime/test/session.test.ts";
import "./../packages/runtime/test/model.test.ts";
import "./../packages/tools/test/patch.test.ts";
import "./../packages/tools/test/mcp.test.ts";
import "./../packages/orchestration/test/validate.test.ts";
import "./../packages/orchestration/test/engine.test.ts";
import "./../packages/memory/test/memory.test.ts";
import "./../packages/sdk/test/client.test.ts";
import "./weekly.test.ts";
import "../packages/runtime/test/prompt.test.ts";
