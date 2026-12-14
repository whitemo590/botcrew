ALTER TABLE schedules ADD COLUMN project_id TEXT REFERENCES projects(id);
CREATE TABLE weekly_inputs (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 facts TEXT NOT NULL
);
CREATE INDEX weekly_by_schedule ON weekly_inputs(schedule_id);
