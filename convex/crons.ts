import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "purge expired razzmatazz trash",
  { hourUTC: 3, minuteUTC: 0 },
  internal.razzmatazz.purgeExpiredTrash,
  {},
);

export default crons;
