import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api } from "./_generated/api";
import { isAllowedOrigin } from "./sync";

const http = httpRouter();

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const allowedOrigin = origin && isAllowedOrigin(origin) ? origin : "https://allenglish.link";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

http.route({
  path: "/api/sync",
  method: "OPTIONS",
  handler: httpAction(async (_ctx, request) => {
    const origin = request.headers.get("Origin");
    if (origin && !isAllowedOrigin(origin)) {
      return new Response("Forbidden Origin", { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: buildCorsHeaders(origin),
    });
  }),
});

http.route({
  path: "/api/sync",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const origin = request.headers.get("Origin");
    if (origin && !isAllowedOrigin(origin)) {
      return new Response(
        JSON.stringify({
          status: "error",
          errorMessage: "Access from this domain is not authorized.",
        }),
        {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    const corsHeaders = {
      ...buildCorsHeaders(origin),
      "Content-Type": "application/json",
    };

    try {
      const body = await request.json();
      const fnPath = String(body?.path || "");
      const rawArgs = body?.args && typeof body.args === "object" ? body.args : {};
      const argsWithOrigin = {
        ...rawArgs,
        origin: origin || rawArgs.origin || undefined,
      };

      let value: unknown = null;
      if (fnPath === "sync:checkSyncCode") {
        value = await ctx.runQuery(api.sync.checkSyncCode, argsWithOrigin);
      } else if (fnPath === "sync:getWorkspaceSnapshot") {
        value = await ctx.runQuery(api.sync.getWorkspaceSnapshot, argsWithOrigin);
      } else if (fnPath === "sync:createWorkspace") {
        value = await ctx.runMutation(api.sync.createWorkspace, argsWithOrigin);
      } else if (fnPath === "sync:saveWorkspaceState") {
        value = await ctx.runMutation(api.sync.saveWorkspaceState, argsWithOrigin);
      } else if (fnPath === "sync:saveCurriculumOverrides") {
        value = await ctx.runMutation(api.sync.saveCurriculumOverrides, argsWithOrigin);
      } else if (fnPath === "leaderboard:getGameStats") {
        value = await ctx.runQuery(api.leaderboard.getGameStats, argsWithOrigin);
      } else if (fnPath === "leaderboard:saveGameStats") {
        value = await ctx.runMutation(api.leaderboard.saveGameStats, argsWithOrigin);
      } else if (fnPath === "razzmatazz:verifyWorkspace") {
        value = await ctx.runQuery(api.razzmatazz.verifyWorkspace, argsWithOrigin);
      } else if (fnPath === "razzmatazz:getDashboard") {
        value = await ctx.runQuery(api.razzmatazz.getDashboard, argsWithOrigin);
      } else if (fnPath === "razzmatazz:getQuiz") {
        value = await ctx.runQuery(api.razzmatazz.getQuiz, argsWithOrigin);
      } else if (fnPath === "razzmatazz:getResult") {
        value = await ctx.runQuery(api.razzmatazz.getResult, argsWithOrigin);
      } else if (fnPath === "razzmatazz:createQuiz") {
        value = await ctx.runMutation(api.razzmatazz.createQuiz, argsWithOrigin);
      } else if (fnPath === "razzmatazz:updateQuiz") {
        value = await ctx.runMutation(api.razzmatazz.updateQuiz, argsWithOrigin);
      } else if (fnPath === "razzmatazz:moveQuizzes") {
        value = await ctx.runMutation(api.razzmatazz.moveQuizzes, argsWithOrigin);
      } else if (fnPath === "razzmatazz:toggleFavorite") {
        value = await ctx.runMutation(api.razzmatazz.toggleFavorite, argsWithOrigin);
      } else if (fnPath === "razzmatazz:softDeleteQuizzes") {
        value = await ctx.runMutation(api.razzmatazz.softDeleteQuizzes, argsWithOrigin);
      } else if (fnPath === "razzmatazz:restoreQuizzes") {
        value = await ctx.runMutation(api.razzmatazz.restoreQuizzes, argsWithOrigin);
      } else if (fnPath === "razzmatazz:permanentDeleteQuizzes") {
        value = await ctx.runMutation(api.razzmatazz.permanentDeleteQuizzes, argsWithOrigin);
      } else if (fnPath === "razzmatazz:duplicateQuiz") {
        value = await ctx.runMutation(api.razzmatazz.duplicateQuiz, argsWithOrigin);
      } else if (fnPath === "razzmatazz:combineQuizzes") {
        value = await ctx.runMutation(api.razzmatazz.combineQuizzes, argsWithOrigin);
      } else if (fnPath === "razzmatazz:createFolder") {
        value = await ctx.runMutation(api.razzmatazz.createFolder, argsWithOrigin);
      } else if (fnPath === "razzmatazz:renameFolder") {
        value = await ctx.runMutation(api.razzmatazz.renameFolder, argsWithOrigin);
      } else if (fnPath === "razzmatazz:deleteFolder") {
        value = await ctx.runMutation(api.razzmatazz.deleteFolder, argsWithOrigin);
      } else if (fnPath === "razzmatazz:saveResult") {
        value = await ctx.runMutation(api.razzmatazz.saveResult, argsWithOrigin);
      } else if (fnPath === "razzmatazz:deleteResult") {
        value = await ctx.runMutation(api.razzmatazz.deleteResult, argsWithOrigin);
      } else if (fnPath === "razzmatazz:updateSettings") {
        value = await ctx.runMutation(api.razzmatazz.updateSettings, argsWithOrigin);
      } else {
        return new Response(
          JSON.stringify({ status: "error", errorMessage: "Unknown sync endpoint" }),
          { status: 400, headers: corsHeaders }
        );
      }

      return new Response(
        JSON.stringify({ status: "success", value }),
        { status: 200, headers: corsHeaders }
      );
    } catch (err) {
      return new Response(
        JSON.stringify({
          status: "error",
          errorMessage: err instanceof Error ? err.message : "Request failed",
        }),
        { status: 400, headers: corsHeaders }
      );
    }
  }),
});

export default http;
