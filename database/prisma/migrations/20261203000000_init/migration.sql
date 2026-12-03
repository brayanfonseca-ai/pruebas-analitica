-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "apps" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "owner_id" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'desarrollo',

    CONSTRAINT "apps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tables" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source_name" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "columns" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "table_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logical_type" TEXT,
    "null_count" INTEGER,
    "distinct_count" INTEGER,

    CONSTRAINT "columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_sheets" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "doc_json" TEXT NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'privada',
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "app_sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'privada',
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_items" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "description" TEXT,
    "resolved_json" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    "certified" INTEGER NOT NULL DEFAULT 0,
    "certified_by" TEXT,
    "certified_at" TEXT,
    "certified_note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "format_json" TEXT,

    CONSTRAINT "master_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_item_versions" (
    "item_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "description" TEXT,
    "message" TEXT NOT NULL DEFAULT '',
    "author_name" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "master_item_versions_pkey" PRIMARY KEY ("item_id","version")
);

-- CreateTable
CREATE TABLE "scripts" (
    "app_id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "scripts_pkey" PRIMARY KEY ("app_id")
);

-- CreateTable
CREATE TABLE "script_versions" (
    "app_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "author_id" TEXT,
    "author_name" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "script_versions_pkey" PRIMARY KEY ("app_id","version")
);

-- CreateTable
CREATE TABLE "associations" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "left_table" TEXT NOT NULL,
    "right_table" TEXT NOT NULL,
    "fields_json" TEXT NOT NULL,
    "basis" TEXT,
    "confidence" DOUBLE PRECISION,
    "is_custom" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "associations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "table_sources" (
    "table_id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "conn_id" TEXT NOT NULL,
    "conn_name" TEXT NOT NULL,
    "connector" TEXT NOT NULL,
    "params_json" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "table_sources_pkey" PRIMARY KEY ("table_id")
);

-- CreateTable
CREATE TABLE "field_overrides" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "app_id" TEXT NOT NULL,
    "table_id" TEXT NOT NULL,
    "source_field" TEXT NOT NULL,
    "rename" TEXT,
    "forced_type" TEXT,
    "hidden" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "field_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logical_model" (
    "app_id" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "doc_json" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "logical_model_pkey" PRIMARY KEY ("app_id")
);

-- CreateTable
CREATE TABLE "ml_experiments" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "table_ref" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "ml_experiments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ml_runs" (
    "id" TEXT NOT NULL,
    "experiment_id" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "label" TEXT,
    "params_json" TEXT NOT NULL,
    "result_json" TEXT NOT NULL,
    "metric_name" TEXT,
    "metric_value" DOUBLE PRECISION,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "ml_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_state" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "notification_state_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "notification_reads" (
    "id" TEXT NOT NULL,
    "read_at" TEXT NOT NULL,

    CONSTRAINT "notification_reads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "active" INTEGER NOT NULL DEFAULT 1,
    "permissions_json" TEXT NOT NULL DEFAULT '{}',
    "password_hash" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    "last_login" TEXT,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "token_hash" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    "expires_at" BIGINT NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role" TEXT NOT NULL,
    "permissions" TEXT NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role")
);

-- CreateTable
CREATE TABLE "custom_roles" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT NOT NULL,
    "created_by" TEXT,
    "created_at" TEXT,
    "updated_at" TEXT,

    CONSTRAINT "custom_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_audit" (
    "id" TEXT NOT NULL,
    "at" TEXT NOT NULL,
    "actor_id" TEXT,
    "actor_name" TEXT,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "target_label" TEXT,
    "summary" TEXT,
    "detail_json" TEXT,

    CONSTRAINT "security_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_connections" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT,
    "name" TEXT NOT NULL,
    "connector" TEXT NOT NULL,
    "space" TEXT,
    "description" TEXT,
    "config_json" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "data_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connection_shares" (
    "connection_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "shared_by" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "connection_shares_pkey" PRIMARY KEY ("connection_id","user_id")
);

-- CreateTable
CREATE TABLE "app_notes" (
    "app_id" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "app_notes_pkey" PRIMARY KEY ("app_id")
);

-- CreateTable
CREATE TABLE "table_notes" (
    "app_id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "grain" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "table_notes_pkey" PRIMARY KEY ("app_id","table_name")
);

-- CreateTable
CREATE TABLE "column_notes" (
    "app_id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "column_name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "semantic" TEXT NOT NULL DEFAULT '',
    "synonyms" TEXT NOT NULL DEFAULT '',
    "joins_json" TEXT NOT NULL DEFAULT '[]',
    "updated_by" TEXT,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "column_notes_pkey" PRIMARY KEY ("app_id","table_name","column_name")
);

-- CreateTable
CREATE TABLE "embeds" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "allowed_origins" TEXT NOT NULL DEFAULT '',
    "expires_at" TEXT,
    "options_json" TEXT NOT NULL DEFAULT '{}',
    "created_by" TEXT,
    "created_at" TEXT NOT NULL,
    "last_used_at" TEXT,
    "views" INTEGER NOT NULL DEFAULT 0,
    "sheet_ids" TEXT,

    CONSTRAINT "embeds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notebooks" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cells_json" TEXT NOT NULL,
    "owner_id" TEXT,
    "owner_name" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "notebooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comments" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "object_id" TEXT NOT NULL,
    "point" TEXT,
    "text" TEXT NOT NULL,
    "author_id" TEXT,
    "author_name" TEXT,
    "resolved" INTEGER NOT NULL DEFAULT 0,
    "selections_json" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_events" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "app_id" TEXT,
    "ref_id" TEXT,
    "extra" TEXT,
    "user_id" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "automation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedules" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "interval_minutes" INTEGER,
    "time_of_day" TEXT,
    "weekday" INTEGER,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "notify" TEXT NOT NULL DEFAULT 'fail',
    "owner_id" TEXT,
    "last_run_at" TEXT,
    "last_status" TEXT,
    "last_message" TEXT,
    "last_duration_ms" INTEGER,
    "next_run_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reload_runs" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT,
    "duration_ms" INTEGER,
    "user_id" TEXT,
    "started_at" TEXT NOT NULL,

    CONSTRAINT "reload_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "table_loads" (
    "seq" BIGSERIAL NOT NULL,
    "app_id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "rows" INTEGER NOT NULL,
    "columns" INTEGER NOT NULL,
    "trigger" TEXT NOT NULL,
    "loaded_at" TEXT NOT NULL,

    CONSTRAINT "table_loads_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "master_id" TEXT,
    "selections_json" TEXT,
    "check_mode" TEXT NOT NULL DEFAULT 'reload',
    "interval_minutes" INTEGER,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "owner_id" TEXT,
    "owner_name" TEXT,
    "state" TEXT NOT NULL DEFAULT 'unknown',
    "last_value" DOUBLE PRECISION,
    "prev_value" DOUBLE PRECISION,
    "last_checked_at" TEXT,
    "last_triggered_at" TEXT,
    "last_message" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    "action_id" TEXT,

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "action_lists" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "table_name" TEXT,
    "selections_json" TEXT,
    "where_expr" TEXT,
    "fields_json" TEXT,
    "sort_field" TEXT,
    "sort_desc" INTEGER NOT NULL DEFAULT 1,
    "webhook_url" TEXT,
    "owner_id" TEXT,
    "owner_name" TEXT,
    "last_run_at" TEXT,
    "last_count" INTEGER,
    "last_status" TEXT,
    "last_message" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "action_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "watchdogs" (
    "app_id" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "threshold_pct" DOUBLE PRECISION NOT NULL DEFAULT 15,
    "measures_json" TEXT,
    "owner_id" TEXT,
    "last_run_at" TEXT,
    "last_summary_json" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "watchdogs_pkey" PRIMARY KEY ("app_id")
);

-- CreateTable
CREATE TABLE "flows" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "graph_json" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 0,
    "webhook_token" TEXT,
    "owner_id" TEXT,
    "owner_name" TEXT,
    "next_run_at" TEXT,
    "last_run_at" TEXT,
    "last_status" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "flows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flow_runs" (
    "id" TEXT NOT NULL,
    "flow_id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "steps_json" TEXT,
    "duration_ms" INTEGER,
    "started_at" TEXT NOT NULL,

    CONSTRAINT "flow_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flow_credentials" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config_json" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "flow_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agents" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "owner_name" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "color" TEXT,
    "template" TEXT,
    "instructions" TEXT,
    "app_id" TEXT,
    "tools" TEXT,
    "knowledge" INTEGER NOT NULL DEFAULT 1,
    "memory" INTEGER NOT NULL DEFAULT 8,
    "max_steps" INTEGER NOT NULL DEFAULT 5,
    "style" TEXT,
    "guard_pii" INTEGER NOT NULL DEFAULT 1,
    "starters_json" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "layout_json" TEXT,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_conversations" (
    "id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT,
    "messages_json" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "agent_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_settings" (
    "user_id" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 0,
    "sources" TEXT,
    "retention_days" INTEGER NOT NULL DEFAULT 0,
    "enabled_at" TEXT,
    "updated_at" TEXT,

    CONSTRAINT "knowledge_settings_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "knowledge_docs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "app_id" TEXT,
    "app_name" TEXT,
    "kind" TEXT NOT NULL,
    "ref" TEXT,
    "title" TEXT NOT NULL,
    "text" TEXT,
    "meta_json" TEXT,
    "entities" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "knowledge_docs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_entities" (
    "user_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "app_id" TEXT,
    "docs" INTEGER NOT NULL DEFAULT 0,
    "first_at" TEXT,
    "last_at" TEXT,

    CONSTRAINT "knowledge_entities_pkey" PRIMARY KEY ("user_id","key")
);

-- CreateTable
CREATE TABLE "knowledge_edges" (
    "user_id" TEXT NOT NULL,
    "a" TEXT NOT NULL,
    "b" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "knowledge_edges_pkey" PRIMARY KEY ("user_id","a","b")
);

-- CreateIndex
CREATE INDEX "tables_app_id_idx" ON "tables"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "columns_seq_key" ON "columns"("seq");

-- CreateIndex
CREATE INDEX "columns_table_id_idx" ON "columns"("table_id");

-- CreateIndex
CREATE INDEX "app_sheets_app_id_idx" ON "app_sheets"("app_id");

-- CreateIndex
CREATE INDEX "master_items_app_id_idx" ON "master_items"("app_id");

-- CreateIndex
CREATE INDEX "associations_app_id_idx" ON "associations"("app_id");

-- CreateIndex
CREATE INDEX "table_sources_app_id_idx" ON "table_sources"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "field_overrides_seq_key" ON "field_overrides"("seq");

-- CreateIndex
CREATE INDEX "field_overrides_app_id_idx" ON "field_overrides"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "field_overrides_table_id_source_field_key" ON "field_overrides"("table_id", "source_field");

-- CreateIndex
CREATE INDEX "ml_experiments_app_id_idx" ON "ml_experiments"("app_id");

-- CreateIndex
CREATE INDEX "ml_runs_experiment_id_idx" ON "ml_runs"("experiment_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "ix_security_audit_at" ON "security_audit"("at");

-- CreateIndex
CREATE INDEX "data_connections_owner_id_idx" ON "data_connections"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "embeds_token_key" ON "embeds"("token");

-- CreateIndex
CREATE INDEX "embeds_app_id_idx" ON "embeds"("app_id");

-- CreateIndex
CREATE INDEX "notebooks_app_id_idx" ON "notebooks"("app_id");

-- CreateIndex
CREATE INDEX "comments_app_id_sheet_id_idx" ON "comments"("app_id", "sheet_id");

-- CreateIndex
CREATE INDEX "automation_events_user_id_created_at_idx" ON "automation_events"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "schedules_app_id_key" ON "schedules"("app_id");

-- CreateIndex
CREATE INDEX "reload_runs_app_id_started_at_idx" ON "reload_runs"("app_id", "started_at");

-- CreateIndex
CREATE INDEX "table_loads_app_id_table_name_idx" ON "table_loads"("app_id", "table_name");

-- CreateIndex
CREATE INDEX "alerts_app_id_idx" ON "alerts"("app_id");

-- CreateIndex
CREATE INDEX "action_lists_app_id_idx" ON "action_lists"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "flows_webhook_token_key" ON "flows"("webhook_token");

-- CreateIndex
CREATE INDEX "flow_runs_flow_id_started_at_idx" ON "flow_runs"("flow_id", "started_at");

-- CreateIndex
CREATE INDEX "flow_credentials_owner_id_idx" ON "flow_credentials"("owner_id");

-- CreateIndex
CREATE INDEX "ix_agent_conv" ON "agent_conversations"("agent_id", "user_id", "updated_at");

-- CreateIndex
CREATE INDEX "ix_kdocs_user" ON "knowledge_docs"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ux_kdocs_ref" ON "knowledge_docs"("user_id", "ref");

-- AddForeignKey
ALTER TABLE "tables" ADD CONSTRAINT "tables_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "columns" ADD CONSTRAINT "columns_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_sheets" ADD CONSTRAINT "app_sheets_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_items" ADD CONSTRAINT "master_items_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_item_versions" ADD CONSTRAINT "master_item_versions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "master_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "associations" ADD CONSTRAINT "associations_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_sources" ADD CONSTRAINT "table_sources_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_overrides" ADD CONSTRAINT "field_overrides_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logical_model" ADD CONSTRAINT "logical_model_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ml_experiments" ADD CONSTRAINT "ml_experiments_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ml_runs" ADD CONSTRAINT "ml_runs_experiment_id_fkey" FOREIGN KEY ("experiment_id") REFERENCES "ml_experiments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_notes" ADD CONSTRAINT "app_notes_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_notes" ADD CONSTRAINT "table_notes_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "column_notes" ADD CONSTRAINT "column_notes_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "embeds" ADD CONSTRAINT "embeds_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notebooks" ADD CONSTRAINT "notebooks_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comments" ADD CONSTRAINT "comments_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reload_runs" ADD CONSTRAINT "reload_runs_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_loads" ADD CONSTRAINT "table_loads_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "action_lists" ADD CONSTRAINT "action_lists_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchdogs" ADD CONSTRAINT "watchdogs_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flow_runs" ADD CONSTRAINT "flow_runs_flow_id_fkey" FOREIGN KEY ("flow_id") REFERENCES "flows"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Restricciones que Prisma no modela (se mantienen a mano).
ALTER TABLE "master_items" ADD CONSTRAINT "master_items_kind_check" CHECK ("kind" IN ('dimension', 'measure'));
