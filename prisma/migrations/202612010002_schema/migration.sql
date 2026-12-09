BEGIN;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "AccountRole" AS ENUM ('consultant', 'administrator');

-- CreateEnum
CREATE TYPE "AccountState" AS ENUM ('invited', 'active', 'suspended');

-- CreateEnum
CREATE TYPE "ProjectState" AS ENUM ('open', 'closed', 'archived');

-- CreateEnum
CREATE TYPE "MemoryKind" AS ENUM ('consultant_message', 'agent_message', 'summary', 'lesson_candidate');

-- CreateEnum
CREATE TYPE "EvidenceState" AS ENUM ('unscanned', 'extracting', 'ready', 'quarantined', 'failed', 'withdrawn');

-- CreateEnum
CREATE TYPE "TaskState" AS ENUM ('pending_dispatch', 'queued', 'running', 'succeeded', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "UsageKind" AS ENUM ('reserved', 'consumed', 'released');

-- CreateEnum
CREATE TYPE "ConditionKind" AS ENUM ('minimum', 'coordination', 'tradeoff');

-- CreateTable
CREATE TABLE "user_accounts" (
    "id" UUID NOT NULL,
    "identity_project" TEXT NOT NULL,
    "identity_tenant" TEXT NOT NULL,
    "identity_subject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "role" "AccountRole" NOT NULL,
    "state" "AccountState" NOT NULL DEFAULT 'invited',
    "maximum_open_projects" INTEGER NOT NULL DEFAULT 0,
    "open_project_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_workspaces" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "scope_description" TEXT NOT NULL DEFAULT '',
    "state" "ProjectState" NOT NULL DEFAULT 'open',
    "record_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "framework_releases" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'Cliath',
    "version" TEXT NOT NULL,
    "source_sha256" CHAR(64) NOT NULL,
    "source_manifest" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "framework_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "requirements" (
    "framework_release_id" UUID NOT NULL,
    "id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "rule_text" TEXT NOT NULL,
    "required_outcomes" JSONB NOT NULL,
    "source_record" JSONB NOT NULL,

    CONSTRAINT "requirements_pkey" PRIMARY KEY ("framework_release_id","id")
);

-- CreateTable
CREATE TABLE "linked_condition_definitions" (
    "framework_release_id" UUID NOT NULL,
    "id" TEXT NOT NULL,
    "requirement_id" TEXT NOT NULL,
    "related_requirement_id" TEXT NOT NULL,
    "kind" "ConditionKind" NOT NULL,
    "definition" TEXT NOT NULL,
    "source_record" JSONB NOT NULL,

    CONSTRAINT "linked_condition_definitions_pkey" PRIMARY KEY ("framework_release_id","id")
);

-- CreateTable
CREATE TABLE "agent_template_releases" (
    "id" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "framework_release_id" UUID NOT NULL,
    "knowledge_version" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "agent_template_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_agents" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "template_release_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_memory_entries" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "project_agent_id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "kind" "MemoryKind" NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_memory_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_versions" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "byte_size" BIGINT NOT NULL,
    "source_sha256" CHAR(64) NOT NULL,
    "storage_bucket" TEXT NOT NULL,
    "storage_object" TEXT NOT NULL,
    "storage_generation" TEXT NOT NULL,
    "state" "EvidenceState" NOT NULL DEFAULT 'unscanned',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retrieval_chunks" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "evidence_version_id" UUID NOT NULL,
    "source_anchor" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embedding_model" TEXT NOT NULL,
    "embedding_version" TEXT NOT NULL,
    "embedding" vector(768),
    "search_vector" tsvector,

    CONSTRAINT "retrieval_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tasks" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "client_workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "project_agent_id" UUID NOT NULL,
    "idempotency_key" UUID NOT NULL,
    "task_type" TEXT NOT NULL,
    "state" "TaskState" NOT NULL DEFAULT 'pending_dispatch',
    "input" JSONB NOT NULL,
    "checkpoint" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_events" (
    "id" UUID NOT NULL,
    "consultant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "event_key" TEXT NOT NULL,
    "kind" "UsageKind" NOT NULL,
    "tokens" BIGINT NOT NULL,
    "cost_gbp" DECIMAL(18,6) NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "administration_events" (
    "id" UUID NOT NULL,
    "administrator_id" UUID NOT NULL,
    "target_account_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "previous_allowance" INTEGER,
    "new_allowance" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "administration_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_identity_project_identity_tenant_identity_sub_key" ON "user_accounts"("identity_project", "identity_tenant", "identity_subject");

-- CreateIndex
CREATE UNIQUE INDEX "client_workspaces_consultant_id_id_key" ON "client_workspaces"("consultant_id", "id");

-- CreateIndex
CREATE INDEX "projects_consultant_id_state_idx" ON "projects"("consultant_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "projects_consultant_id_client_workspace_id_id_key" ON "projects"("consultant_id", "client_workspace_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "framework_releases_name_version_key" ON "framework_releases"("name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "requirements_framework_release_id_ordinal_key" ON "requirements"("framework_release_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "agent_template_releases_version_key" ON "agent_template_releases"("version");

-- CreateIndex
CREATE UNIQUE INDEX "project_agents_project_id_key" ON "project_agents"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_agent_project_boundary" ON "project_agents"("consultant_id", "client_workspace_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_agent_identity_boundary" ON "project_agents"("consultant_id", "client_workspace_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "project_memory_entries_sequence_key" ON "project_memory_entries"("sequence");

-- CreateIndex
CREATE INDEX "project_memory_entries_project_id_sequence_idx" ON "project_memory_entries"("project_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_versions_consultant_id_client_workspace_id_project_key" ON "evidence_versions"("consultant_id", "client_workspace_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_versions_project_id_document_id_version_key" ON "evidence_versions"("project_id", "document_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tasks_consultant_id_project_id_idempotency_key_key" ON "agent_tasks"("consultant_id", "project_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tasks_consultant_id_project_id_id_key" ON "agent_tasks"("consultant_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "usage_events_task_id_event_key_key" ON "usage_events"("task_id", "event_key");

-- AddForeignKey
ALTER TABLE "client_workspaces" ADD CONSTRAINT "client_workspaces_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_consultant_id_client_workspace_id_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id") REFERENCES "client_workspaces"("consultant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_framework_release_id_fkey" FOREIGN KEY ("framework_release_id") REFERENCES "framework_releases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "linked_condition_definitions" ADD CONSTRAINT "linked_condition_definitions_framework_release_id_fkey" FOREIGN KEY ("framework_release_id") REFERENCES "framework_releases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "linked_condition_definitions" ADD CONSTRAINT "linked_condition_definitions_framework_release_id_requirem_fkey" FOREIGN KEY ("framework_release_id", "requirement_id") REFERENCES "requirements"("framework_release_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "linked_condition_definitions" ADD CONSTRAINT "linked_condition_definitions_framework_release_id_related__fkey" FOREIGN KEY ("framework_release_id", "related_requirement_id") REFERENCES "requirements"("framework_release_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_template_releases" ADD CONSTRAINT "agent_template_releases_framework_release_id_fkey" FOREIGN KEY ("framework_release_id") REFERENCES "framework_releases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_agents" ADD CONSTRAINT "project_agents_consultant_id_client_workspace_id_project_i_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id") REFERENCES "projects"("consultant_id", "client_workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_agents" ADD CONSTRAINT "project_agents_template_release_id_fkey" FOREIGN KEY ("template_release_id") REFERENCES "agent_template_releases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memory_entries" ADD CONSTRAINT "project_memory_entries_consultant_id_client_workspace_id_p_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id", "project_agent_id") REFERENCES "project_agents"("consultant_id", "client_workspace_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_versions" ADD CONSTRAINT "evidence_versions_consultant_id_client_workspace_id_projec_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id") REFERENCES "projects"("consultant_id", "client_workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retrieval_chunks" ADD CONSTRAINT "retrieval_chunks_consultant_id_client_workspace_id_project_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id", "evidence_version_id") REFERENCES "evidence_versions"("consultant_id", "client_workspace_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_consultant_id_client_workspace_id_project_id_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id") REFERENCES "projects"("consultant_id", "client_workspace_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_consultant_id_client_workspace_id_project_id_p_fkey" FOREIGN KEY ("consultant_id", "client_workspace_id", "project_id", "project_agent_id") REFERENCES "project_agents"("consultant_id", "client_workspace_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_consultant_id_project_id_task_id_fkey" FOREIGN KEY ("consultant_id", "project_id", "task_id") REFERENCES "agent_tasks"("consultant_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "administration_events" ADD CONSTRAINT "administration_events_administrator_id_fkey" FOREIGN KEY ("administrator_id") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "administration_events" ADD CONSTRAINT "administration_events_target_account_id_fkey" FOREIGN KEY ("target_account_id") REFERENCES "user_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
