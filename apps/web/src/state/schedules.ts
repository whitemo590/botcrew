import type { Schedule, ScheduleInput } from "@botcrew/protocol";
export type { ScheduleInput } from "@botcrew/protocol";
import { rpc } from "../peer.ts";
import { state, set, fail } from "./core.ts";

let schedulesLoadToken = 0;

export async function loadSchedules(): Promise<void> {
  const token = ++schedulesLoadToken;
  set({ schedulesLoading: true });
  try {
    const list = await rpc("schedules.list", {});
    if (token !== schedulesLoadToken) return;
    set({ schedules: list, schedulesLoading: false });
  } catch (error) {
    if (token === schedulesLoadToken) set({ schedulesLoading: false });
    fail(error);
  }
}

export async function createSchedule(input: ScheduleInput): Promise<boolean> {
  try {
    const schedule = await rpc("schedules.create", input);
    set({
      schedules: [schedule, ...state.schedules.filter((item) => item.id !== schedule.id)],
    });
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

export async function toggleSchedule(scheduleId: string, enabled: boolean): Promise<void> {
  try {
    const schedule = await rpc("schedules.setEnabled", { scheduleId, enabled });
    set({
      schedules: state.schedules.map((item) => (item.id === schedule.id ? schedule : item)),
    });
  } catch (error) {
    fail(error);
  }
}

export async function deleteSchedule(scheduleId: string): Promise<void> {
  try {
    await rpc("schedules.delete", { scheduleId });
    set({ schedules: state.schedules.filter((item) => item.id !== scheduleId) });
  } catch (error) {
    fail(error);
  }
}

export function isWeeklyFollowUp(schedule: Schedule): boolean {
  return schedule.templateId === "project-weekly" && !!schedule.projectId;
}
