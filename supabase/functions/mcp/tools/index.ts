import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres } from "../rlsPostgres.ts";
import { completeTask } from "./completeTask.ts";
import { findProspects } from "./findProspects.ts";
import { logActivity } from "./logActivity.ts";
import { manageOpportunity } from "./manageOpportunity.ts";
import {
  prepareCampaign,
  previewCampaignAudience,
  readCampaign,
} from "./prepareCampaign.ts";
import { prepareOutreach, readOutreachDraft } from "./prepareOutreach.ts";
import { readTimeline } from "./readTimeline.ts";
import { saveProspect } from "./saveProspect.ts";

export const CRM_TOOLS: readonly CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
>[] = [
  completeTask,
  findProspects,
  saveProspect,
  logActivity,
  manageOpportunity,
  prepareOutreach,
  readOutreachDraft,
  previewCampaignAudience,
  prepareCampaign,
  readCampaign,
  readTimeline,
];
