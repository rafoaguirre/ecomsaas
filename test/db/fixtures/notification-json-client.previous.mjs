// Frozen from the locally verified earlier JSON-client worker image.
// Image ID sha256:9de88e3bb8309dcea36875431398059b3c2dc14ed81a54facffdc9281aa326fe
// Extracted offline with SupabaseNotificationDeliveryStore.toString().
// Keep the class source unchanged so the checksum identifies the old binary's code.
export const historicalClientSourceSha256 =
  'c17c2f2b201b6bf887e811fc23400bdd4b5d0f5f3b60d8c1a62c53c581054872';

// prettier-ignore
export const HistoricalJsonNotificationDeliveryStore = class {
  constructor(supabase) {
    this.supabase = supabase;
  }
  supabase;
  async claim(input) {
    const { data, error } = await this.supabase.rpc("claim_notification_delivery", {
      p_channel: input.channel,
      p_idempotency_key: input.idempotencyKey,
      p_lease_seconds: input.leaseSeconds ?? 300,
      p_metadata: input.metadata ?? {}
    });
    if (error) {
      throw new Error(`Failed to claim notification delivery: ${error.message}`);
    }
    if (data?.status === "claimed" && typeof data.leaseToken === "string") {
      return { status: "claimed", leaseToken: data.leaseToken };
    }
    if (data?.status === "already_sent") return { status: "already_sent" };
    if (data?.status === "busy" && Number.isFinite(data.retryAfterSeconds) && data.retryAfterSeconds > 0) {
      return { status: "busy", retryAfterSeconds: data.retryAfterSeconds };
    }
    throw new Error("Invalid notification claim result; apply notification recovery migration");
  }
  async markDelivered(input) {
    const { data, error } = await this.supabase.from("notification_deliveries").update({
      status: "sent",
      delivered_at: (/* @__PURE__ */ new Date()).toISOString(),
      last_error: null
    }).eq("channel", input.channel).eq("idempotency_key", input.idempotencyKey).eq("claim_token", input.leaseToken).eq("status", "pending").select("id");
    if (error) {
      throw new Error(`Failed to mark notification delivery as sent: ${error.message}`);
    }
    if (!data?.length) throw new Error("Notification delivery lease was lost");
  }
  async markFailed(input) {
    const { data, error } = await this.supabase.from("notification_deliveries").update({
      status: "failed",
      last_error: input.errorMessage
    }).eq("channel", input.channel).eq("idempotency_key", input.idempotencyKey).eq("claim_token", input.leaseToken).eq("status", "pending").select("id");
    if (error) {
      throw new Error(`Failed to mark notification delivery as failed: ${error.message}`);
    }
    if (!data?.length) throw new Error("Notification delivery lease was lost");
  }
};
