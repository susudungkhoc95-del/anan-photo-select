import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-only client. The secret key never reaches the browser: all access is
 * performed by our authenticated Next.js route handlers.
 */
let serverClient: SupabaseClient | undefined;

export function getSupabaseServer() {
  if (serverClient) return serverClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Chưa cấu hình Supabase. Hãy kiểm tra file .env.local.");
  }
  serverClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  return serverClient;
}

export const APP_RECORDS_TABLE = "app_records";

export type AppRecord = {
  collection: string;
  record_id: string;
  workspace_id: string;
  payload: unknown;
  created_at?: string;
  updated_at?: string;
};

export async function readAppRecord<T>(collection: string, recordId: string): Promise<T | null> {
  const { data, error } = await getSupabaseServer()
    .from(APP_RECORDS_TABLE)
    .select("payload")
    .eq("scope", "studio")
    .eq("collection", collection)
    .eq("record_id", recordId)
    .maybeSingle();
  if (error) throw new Error(`Không đọc được dữ liệu Supabase: ${error.message}`);
  return (data?.payload as T | undefined) ?? null;
}

export async function readAppRecords(collection: string, workspaceId?: string, options: { limit?: number; offset?: number; orderBy?: "created_at" | "updated_at"; orderByPayload?: number; secondaryOrderByPayload?: number; emptyPayloadIndex?: number; nonEmptyPayloadIndex?: number; ascending?: boolean; payloadIndex?: number; payloadEquals?: string; payloadNotEquals?: string } = {}) {
  // Unbounded reads must page explicitly: Supabase otherwise silently returns
  // only the first 1,000 records, hiding newer workflow activities.
  if (options.limit === undefined && options.offset === undefined) {
    const records: AppRecord[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const page = await readAppRecords(collection, workspaceId, { ...options, limit: pageSize, offset });
      records.push(...page);
      if (page.length < pageSize) return records;
    }
  }
  let query = getSupabaseServer()
    .from(APP_RECORDS_TABLE)
    .select("collection, record_id, workspace_id, payload, created_at, updated_at")
    .eq("collection", collection);
  if (workspaceId !== undefined) query = query.eq("workspace_id", workspaceId);
  if (options.payloadIndex !== undefined && options.payloadEquals !== undefined) query = query.eq(`payload->>${options.payloadIndex}`, options.payloadEquals);
  if (options.payloadIndex !== undefined && options.payloadNotEquals !== undefined) query = query.neq(`payload->>${options.payloadIndex}`, options.payloadNotEquals);
  if (options.emptyPayloadIndex !== undefined) query = query.or(`payload->>${options.emptyPayloadIndex}.is.null,payload->>${options.emptyPayloadIndex}.eq.`);
  if (options.nonEmptyPayloadIndex !== undefined) query = query.not(`payload->>${options.nonEmptyPayloadIndex}`, "is", null).neq(`payload->>${options.nonEmptyPayloadIndex}`, "");
  query = query.order(options.orderByPayload !== undefined ? `payload->>${options.orderByPayload}` : options.orderBy || "created_at", { ascending: options.ascending ?? true });
  if (options.secondaryOrderByPayload !== undefined) query = query.order(`payload->>${options.secondaryOrderByPayload}`, { ascending: options.ascending ?? true });
  query = query.order("record_id", { ascending: true });
  if (options.offset !== undefined) query = query.range(options.offset, options.offset + (options.limit ?? 1000) - 1);
  else if (options.limit !== undefined) query = query.limit(options.limit);
  const { data, error } = await query;
  if (error) throw new Error(`Không đọc được dữ liệu Supabase: ${error.message}`);
  return (data || []) as AppRecord[];
}

export async function saveAppRecord(collection: string, recordId: string, payload: unknown, workspaceId = "") {
  const { error } = await getSupabaseServer().from(APP_RECORDS_TABLE).upsert({
    scope: "studio",
    collection,
    record_id: recordId,
    workspace_id: workspaceId,
    payload
  }, { onConflict: "scope,collection,record_id" });
  if (error) throw new Error(`Không lưu được dữ liệu Supabase: ${error.message}`);
}

export async function saveLatestAppRecord(collection: string, recordId: string, payload: { savedAt: string }) {
  const records = getSupabaseServer().from(APP_RECORDS_TABLE);
  const { data, error } = await records.upsert({
    scope: "studio", collection, record_id: recordId, payload
  }, { onConflict: "scope,collection,record_id", ignoreDuplicates: true }).select("record_id");
  if (error) throw new Error(`Không lưu được dữ liệu Supabase: ${error.message}`);
  if (data?.length) return true;

  // Compare the edit timestamp inside the update so a slow request from
  // another tab or server instance cannot overwrite a newer draft.
  const result = await records.update({ payload })
    .eq("scope", "studio")
    .eq("collection", collection)
    .eq("record_id", recordId)
    .or(`payload->>savedAt.is.null,payload->>savedAt.eq.,payload->>savedAt.lt.${payload.savedAt}`)
    .select("record_id");
  if (result.error) throw new Error(`Không lưu được dữ liệu Supabase: ${result.error.message}`);
  return Boolean(result.data?.length);
}

export async function removeAppRecord(collection: string, recordId: string, workspaceId?: string) {
  let query = getSupabaseServer()
    .from(APP_RECORDS_TABLE)
    .delete()
    .eq("collection", collection)
    .eq("record_id", recordId);
  if (workspaceId !== undefined) query = query.eq("workspace_id", workspaceId);
  const { error } = await query;
  if (error) throw new Error(`Không xóa được dữ liệu Supabase: ${error.message}`);
}

export async function insertAppRecordOnce(collection: string, recordId: string, payload: unknown, workspaceId: string) {
  const { data, error } = await getSupabaseServer().from(APP_RECORDS_TABLE).upsert({
    scope: "studio", collection, record_id: recordId, workspace_id: workspaceId, payload
  }, { onConflict: "scope,collection,record_id", ignoreDuplicates: true }).select("record_id");
  if (error) throw new Error(`Không lưu được lịch sử tải RAW: ${error.message}`);
  return Boolean(data?.length);
}
