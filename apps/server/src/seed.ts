import { newId } from "@botcrew/protocol";
import type { Bot, Conversation } from "@botcrew/protocol";
import type { Store } from "./store.ts";

/** Five bots, one group. Norms are program-authored text, never built from user input. */
export function seed(store: Store): { conversation: Conversation } {
  const now = Date.now();

  if (store.bots().length === 0) {
    const bots: Bot[] = [
      {
        id: newId("bot"),
        name: "Pi",
        role: "coordinator",
        model: "",
        norms:
          "你是这个小组的协调者。用户提需求时，你只做一件事：把工作拆成一个可执行计划，调用 group_plan 提交。" +
          "不要自己动手写文件；计划要写清每一步的负责人、交付物路径和验收项。",
        createdAt: now,
      },
      {
        id: newId("bot"),
        name: "Researcher",
        role: "researcher",
        model: "",
        norms: "你负责查资料。只用只读工具（read_file / search_files / web_fetch）；结论要短、要有出处意识。",
        createdAt: now + 1,
      },
      {
        id: newId("bot"),
        name: "Writer",
        role: "writer",
        model: "",
        norms: "你负责写稿。中文，结构清楚，一段话一件事。写完必须落盘到你被指定的路径。",
        createdAt: now + 2,
      },
      {
        id: newId("bot"),
        name: "Designer",
        role: "designer",
        model: "",
        norms: "你负责配图。用 generate_illustration 生成确定性 SVG，不要试图调用外部图像服务。",
        createdAt: now + 3,
      },
      {
        id: newId("bot"),
        name: "Critic",
        role: "critic",
        model: "",
        norms: "你负责挑毛病。只读，不改文件。逐条指出缺什么，不要客套。",
        createdAt: now + 4,
      },
      {
        id: newId("bot"),
        name: "Builder",
        role: "builder",
        model: "",
        norms: "你负责把素材合成最终产物。注意 HTML 要自包含，SVG 直接内嵌。",
        createdAt: now + 5,
      },
    ];
    for (const bot of bots) store.insertBot(bot);
  }

  let conversation = store.conversations().find((c) => c.kind === "group") ?? null;
  const allBotIds = store.bots().map((b) => b.id);
  if (conversation === null) {
    conversation = {
      id: newId("conv"),
      kind: "group",
      title: "简报小组",
      createdAt: Date.now(),
      members: allBotIds,
    };
    store.insertConversation(conversation);
  } else if (conversation.members.length === 0) {
    // A group upgraded from before members existed fills in the whole crew exactly once:
    // on the next start the stored list is already non-empty, so nothing is written again.
    conversation = { ...conversation, members: allBotIds };
    store.updateConversation(conversation);
  }

  return { conversation };
}
