import { rpc } from "../peer.ts";
import { state, set, fail } from "./core.ts";
import { download } from "./download.ts";

export async function loadProjects(): Promise<void> {
  set({ projectsLoading: true });
  try {
    const projects = await rpc("projects.list", {});
    set({ projects, projectsLoading: false });
  } catch (error) {
    set({ projectsLoading: false });
    fail(error);
  }
}

export async function createProject(input: {
  name: string;
  description: string;
  instructions: string;
}): Promise<boolean> {
  try {
    const project = await rpc("projects.create", input);
    set({ projects: [project, ...state.projects], activeProjectId: project.id });
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function editProject(
  projectId: string,
  patch: { name?: string; description?: string; instructions?: string; archived?: boolean },
): Promise<boolean> {
  try {
    const updated = await rpc("projects.update", { projectId, ...patch });
    set({
      projects: state.projects.map((project) =>
        project.id === projectId ? updated : project,
      ),
      ...(updated.archived && state.activeProjectId === projectId
        ? { activeProjectId: null }
        : {}),
    });
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export function setActiveProject(projectId: string | null): void {
  set({ activeProjectId: projectId });
}

export async function loadTemplates(): Promise<void> {
  try {
    const list = await rpc("templates.list", {});
    set({ templates: list });
  } catch (error) {
    fail(error);
  }
}

export async function importTemplate(templateJson: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(templateJson) as {
      name: string;
      description: string;
      topicLabel: string;
      defaultTitle: string;
      budgetUsd: number;
      steps: unknown[];
    };
    await rpc("templates.import", parsed);
    await loadTemplates();
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function exportTemplate(templateId: string): Promise<void> {
  try {
    const exported = await rpc("templates.export", { templateId });
    const blob = new Blob([JSON.stringify(exported, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    download(blob, `${templateId}.json`);
  } catch (error) {
    fail(error);
  }
}

export async function deleteTemplate(templateId: string): Promise<void> {
  try {
    await rpc("templates.delete", { templateId });
    await loadTemplates();
  } catch (error) {
    fail(error);
  }
}
