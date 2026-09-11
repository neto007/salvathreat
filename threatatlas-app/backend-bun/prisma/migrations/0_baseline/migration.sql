-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "public"."collaboratorrole" AS ENUM ('owner', 'editor', 'viewer');

-- CreateEnum
CREATE TYPE "public"."modelstatus" AS ENUM ('in_progress', 'completed', 'archived');

-- CreateEnum
CREATE TYPE "public"."productstatus" AS ENUM ('design', 'development', 'testing', 'deployment', 'production');

-- CreateEnum
CREATE TYPE "public"."userrole" AS ENUM ('admin', 'standard', 'read_only');

-- CreateTable
CREATE TABLE "public"."ai_configs" (
    "id" SERIAL NOT NULL,
    "provider" VARCHAR(50) NOT NULL,
    "model_name" VARCHAR(100) NOT NULL,
    "api_key_encrypted" BYTEA NOT NULL,
    "base_url" VARCHAR(500),
    "temperature" DOUBLE PRECISION,
    "max_tokens" INTEGER,
    "is_active" BOOLEAN,
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ai_conversations" (
    "id" SERIAL NOT NULL,
    "diagram_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "title" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ai_messages" (
    "id" SERIAL NOT NULL,
    "conversation_id" INTEGER NOT NULL,
    "role" VARCHAR(20) NOT NULL,
    "content" TEXT NOT NULL,
    "proposals" JSON,
    "token_count" INTEGER,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "ai_model_name" VARCHAR(100),
    "ai_provider" VARCHAR(50),

    CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."alembic_version" (
    "version_num" VARCHAR(32) NOT NULL,

    CONSTRAINT "alembic_version_pkc" PRIMARY KEY ("version_num")
);

-- CreateTable
CREATE TABLE "public"."api_tokens" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "prefix" VARCHAR(12) NOT NULL,
    "user_id" INTEGER NOT NULL,
    "last_used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."audit_events" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER,
    "diagram_id" INTEGER,
    "user_id" INTEGER,
    "action" VARCHAR(80) NOT NULL,
    "entity_type" VARCHAR(50),
    "entity_name" VARCHAR(500),
    "details" JSON,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."component_template_mitigations" (
    "id" SERIAL NOT NULL,
    "component_id" INTEGER NOT NULL,
    "mitigation_id" INTEGER NOT NULL,

    CONSTRAINT "component_template_mitigations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."component_template_threats" (
    "id" SERIAL NOT NULL,
    "component_id" INTEGER NOT NULL,
    "threat_id" INTEGER NOT NULL,

    CONSTRAINT "component_template_threats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."component_templates" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "category" VARCHAR(100) NOT NULL,
    "node_type" VARCHAR(50) NOT NULL,
    "icon" VARCHAR(100),
    "description" TEXT,
    "threats" JSON NOT NULL,
    "mitigations" JSON NOT NULL,
    "is_custom" BOOLEAN NOT NULL DEFAULT false,
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_modified" BOOLEAN NOT NULL DEFAULT false,
    "original_name" VARCHAR(200),
    "original_description" TEXT,
    "original_category" VARCHAR(100),
    "original_node_type" VARCHAR(50),
    "original_icon" VARCHAR(100),
    "original_threat_ids" JSON,
    "original_mitigation_ids" JSON,

    CONSTRAINT "component_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_mitigation_versions" (
    "id" SERIAL NOT NULL,
    "version_id" INTEGER NOT NULL,
    "diagram_mitigation_id" INTEGER NOT NULL,
    "element_id" VARCHAR(100) NOT NULL,
    "element_type" VARCHAR(50) NOT NULL,
    "mitigation_id" INTEGER NOT NULL,
    "threat_id" INTEGER,
    "status" VARCHAR(50) NOT NULL,
    "comments" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diagram_mitigation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_mitigations" (
    "id" SERIAL NOT NULL,
    "diagram_id" INTEGER NOT NULL,
    "mitigation_id" INTEGER NOT NULL,
    "element_id" VARCHAR(100) NOT NULL,
    "element_type" VARCHAR(50) NOT NULL,
    "status" VARCHAR(50) NOT NULL,
    "comments" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "threat_id" INTEGER,
    "model_id" INTEGER NOT NULL,

    CONSTRAINT "diagram_mitigations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_threat_attack_techniques" (
    "id" SERIAL NOT NULL,
    "diagram_threat_id" INTEGER NOT NULL,
    "technique_id" VARCHAR(20) NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diagram_threat_attack_techniques_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_threat_versions" (
    "id" SERIAL NOT NULL,
    "version_id" INTEGER NOT NULL,
    "diagram_threat_id" INTEGER NOT NULL,
    "element_id" VARCHAR(100) NOT NULL,
    "element_type" VARCHAR(50) NOT NULL,
    "threat_id" INTEGER NOT NULL,
    "status" VARCHAR(50) NOT NULL,
    "comments" TEXT,
    "likelihood" INTEGER,
    "impact" INTEGER,
    "risk_score" INTEGER,
    "severity" VARCHAR(20),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diagram_threat_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_threats" (
    "id" SERIAL NOT NULL,
    "diagram_id" INTEGER NOT NULL,
    "threat_id" INTEGER NOT NULL,
    "element_id" VARCHAR(100) NOT NULL,
    "element_type" VARCHAR(50) NOT NULL,
    "status" VARCHAR(50) NOT NULL,
    "comments" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "likelihood" INTEGER,
    "impact" INTEGER,
    "risk_score" INTEGER,
    "severity" VARCHAR(20),
    "model_id" INTEGER NOT NULL,
    "acceptance_justification" TEXT,
    "acceptance_approver_id" INTEGER,
    "acceptance_review_date" TIMESTAMPTZ(6),
    "accepted_at" TIMESTAMPTZ(6),
    "acceptance_review_status" VARCHAR(20),
    "acceptance_review_note" TEXT,
    "acceptance_reviewed_at" TIMESTAMPTZ(6),

    CONSTRAINT "diagram_threats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagram_versions" (
    "id" SERIAL NOT NULL,
    "diagram_id" INTEGER NOT NULL,
    "version_number" INTEGER NOT NULL,
    "diagram_data" JSON,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" INTEGER,

    CONSTRAINT "diagram_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."diagrams" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "diagram_data" JSON,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_version" INTEGER NOT NULL DEFAULT 0,
    "auto_version" BOOLEAN NOT NULL DEFAULT true,
    "created_by" INTEGER,
    "snapshot" TEXT,

    CONSTRAINT "diagrams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."frameworks" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_custom" BOOLEAN NOT NULL,
    "user_id" INTEGER,

    CONSTRAINT "frameworks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."groups" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "description" VARCHAR(500),
    "role" "public"."userrole" NOT NULL,
    "scim_external_id" VARCHAR(256),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."invitations" (
    "id" SERIAL NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "token" VARCHAR(64) NOT NULL,
    "role" "public"."userrole" NOT NULL,
    "invited_by" INTEGER NOT NULL,
    "is_accepted" BOOLEAN NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" INTEGER,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ldap_providers" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(128) NOT NULL,
    "host" VARCHAR(255) NOT NULL,
    "port" INTEGER NOT NULL,
    "encryption" VARCHAR(16) NOT NULL,
    "verify_cert" BOOLEAN NOT NULL,
    "bind_dn" VARCHAR(1024) NOT NULL,
    "bind_password_encrypted" VARCHAR(2048) NOT NULL,
    "user_base_dn" VARCHAR(1024) NOT NULL,
    "user_filter" VARCHAR(1024) NOT NULL,
    "username_attribute" VARCHAR(128) NOT NULL,
    "email_attribute" VARCHAR(128) NOT NULL,
    "display_name_attribute" VARCHAR(128) NOT NULL,
    "active_directory" BOOLEAN NOT NULL,
    "auto_create_users" BOOLEAN NOT NULL,
    "is_enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ldap_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."mcp_access_tokens" (
    "token_hash" VARCHAR(128) NOT NULL,
    "client_id" VARCHAR(64) NOT NULL,
    "subject" VARCHAR(64) NOT NULL,
    "scopes" JSON NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_access_tokens_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "public"."mcp_authorization_codes" (
    "code" VARCHAR(128) NOT NULL,
    "client_id" VARCHAR(64) NOT NULL,
    "subject" VARCHAR(64) NOT NULL,
    "redirect_uri" VARCHAR(2048) NOT NULL,
    "redirect_uri_provided_explicitly" BOOLEAN NOT NULL DEFAULT true,
    "scopes" JSON NOT NULL,
    "code_challenge" VARCHAR(256) NOT NULL,
    "resource" VARCHAR(2048),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_authorization_codes_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "public"."mcp_oauth_clients" (
    "client_id" VARCHAR(64) NOT NULL,
    "client_secret_encrypted" VARCHAR(1024),
    "client_secret_expires_at" INTEGER,
    "redirect_uris" JSON NOT NULL,
    "token_endpoint_auth_method" VARCHAR(32) NOT NULL DEFAULT 'client_secret_post',
    "grant_types" JSON NOT NULL,
    "response_types" JSON NOT NULL,
    "scope" VARCHAR(256),
    "client_name" VARCHAR(256),
    "client_id_issued_at" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_clients_pkey" PRIMARY KEY ("client_id")
);

-- CreateTable
CREATE TABLE "public"."mcp_pending_authorizations" (
    "id" VARCHAR(64) NOT NULL,
    "client_id" VARCHAR(64) NOT NULL,
    "redirect_uri" VARCHAR(2048) NOT NULL,
    "redirect_uri_provided_explicitly" BOOLEAN NOT NULL DEFAULT true,
    "scopes" JSON NOT NULL,
    "code_challenge" VARCHAR(256) NOT NULL,
    "resource" VARCHAR(2048),
    "state" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_pending_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."mcp_refresh_tokens" (
    "token_hash" VARCHAR(128) NOT NULL,
    "client_id" VARCHAR(64) NOT NULL,
    "subject" VARCHAR(64) NOT NULL,
    "scopes" JSON NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_refresh_tokens_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "public"."mitigations" (
    "id" SERIAL NOT NULL,
    "framework_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "category" VARCHAR(100),
    "is_custom" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" INTEGER,
    "is_modified" BOOLEAN NOT NULL DEFAULT false,
    "original_name" VARCHAR(200),
    "original_description" TEXT,
    "original_category" VARCHAR(100),

    CONSTRAINT "mitigations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."models" (
    "id" SERIAL NOT NULL,
    "diagram_id" INTEGER NOT NULL,
    "framework_id" INTEGER NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "status" "public"."modelstatus" NOT NULL DEFAULT 'in_progress',
    "created_by" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."notifications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "type" VARCHAR(80) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "message" TEXT NOT NULL,
    "link" VARCHAR(500),
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."oidc_providers" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(128) NOT NULL,
    "issuer" VARCHAR(512) NOT NULL,
    "client_id" VARCHAR(256) NOT NULL,
    "client_secret_encrypted" VARCHAR(1024) NOT NULL,
    "scopes" VARCHAR(256) NOT NULL DEFAULT 'openid email profile',
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata_url" VARCHAR(1024),

    CONSTRAINT "oidc_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."product_collaborators" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "role" "public"."collaboratorrole" NOT NULL,
    "added_by" INTEGER NOT NULL,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_collaborators_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."products" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" INTEGER NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "status" "public"."productstatus",
    "repository_url" VARCHAR(500),
    "confluence_url" VARCHAR(500),
    "application_url" VARCHAR(500),
    "business_area" VARCHAR(200),
    "owner_name" VARCHAR(200),
    "owner_email" VARCHAR(255),
    "jira_project_key" VARCHAR(50),
    "reviewer" VARCHAR(500),
    "contributors" TEXT,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."scim_tokens" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "created_by" INTEGER,
    "last_used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scim_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."threats" (
    "id" SERIAL NOT NULL,
    "framework_id" INTEGER NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "category" VARCHAR(100),
    "is_custom" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" INTEGER,
    "is_modified" BOOLEAN NOT NULL DEFAULT false,
    "original_name" VARCHAR(200),
    "original_description" TEXT,
    "original_category" VARCHAR(100),

    CONSTRAINT "threats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."user_groups" (
    "user_id" INTEGER NOT NULL,
    "group_id" INTEGER NOT NULL,

    CONSTRAINT "user_groups_pkey" PRIMARY KEY ("user_id","group_id")
);

-- CreateTable
CREATE TABLE "public"."user_integrations" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "type" VARCHAR(50) NOT NULL,
    "jira_url" VARCHAR(500),
    "jira_email" VARCHAR(255),
    "jira_token_encrypted" TEXT,
    "jira_project_key" VARCHAR(50),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."users" (
    "id" SERIAL NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "username" VARCHAR(100) NOT NULL,
    "hashed_password" VARCHAR(255),
    "full_name" VARCHAR(200),
    "is_active" BOOLEAN NOT NULL,
    "is_superuser" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "role" "public"."userrole" NOT NULL,
    "invited_by" INTEGER,
    "scim_external_id" VARCHAR(256),
    "ldap_provider" VARCHAR(64),
    "ldap_dn" VARCHAR(1024),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ix_ai_configs_id" ON "public"."ai_configs"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_ai_conversations_diagram_id" ON "public"."ai_conversations"("diagram_id" ASC);

-- CreateIndex
CREATE INDEX "ix_ai_conversations_id" ON "public"."ai_conversations"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_ai_conversations_user_id" ON "public"."ai_conversations"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_ai_messages_conversation_id" ON "public"."ai_messages"("conversation_id" ASC);

-- CreateIndex
CREATE INDEX "ix_ai_messages_id" ON "public"."ai_messages"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_api_tokens_id" ON "public"."api_tokens"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_api_tokens_token_hash" ON "public"."api_tokens"("token_hash" ASC);

-- CreateIndex
CREATE INDEX "ix_audit_events_created_at" ON "public"."audit_events"("created_at" ASC);

-- CreateIndex
CREATE INDEX "ix_audit_events_id" ON "public"."audit_events"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_audit_events_product_id" ON "public"."audit_events"("product_id" ASC);

-- CreateIndex
CREATE INDEX "ix_audit_events_product_id_created_at" ON "public"."audit_events"("product_id" ASC, "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "component_template_mitigations_component_id_mitigation_id_key" ON "public"."component_template_mitigations"("component_id" ASC, "mitigation_id" ASC);

-- CreateIndex
CREATE INDEX "ix_ctm_component_id" ON "public"."component_template_mitigations"("component_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "component_template_threats_component_id_threat_id_key" ON "public"."component_template_threats"("component_id" ASC, "threat_id" ASC);

-- CreateIndex
CREATE INDEX "ix_ctt_component_id" ON "public"."component_template_threats"("component_id" ASC);

-- CreateIndex
CREATE INDEX "ix_component_templates_id" ON "public"."component_templates"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_component_templates_slug" ON "public"."component_templates"("slug" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_component_templates_slug" ON "public"."component_templates"("slug" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigation_versions_diagram_mitigation_id" ON "public"."diagram_mitigation_versions"("diagram_mitigation_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigation_versions_id" ON "public"."diagram_mitigation_versions"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigation_versions_mitigation_id" ON "public"."diagram_mitigation_versions"("mitigation_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigation_versions_version_id" ON "public"."diagram_mitigation_versions"("version_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigations_diagram_id" ON "public"."diagram_mitigations"("diagram_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigations_id" ON "public"."diagram_mitigations"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigations_mitigation_id" ON "public"."diagram_mitigations"("mitigation_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigations_model_id" ON "public"."diagram_mitigations"("model_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_mitigations_threat_id" ON "public"."diagram_mitigations"("threat_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threat_attack_techniques_diagram_threat_id" ON "public"."diagram_threat_attack_techniques"("diagram_threat_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_threat_technique" ON "public"."diagram_threat_attack_techniques"("diagram_threat_id" ASC, "technique_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threat_versions_diagram_threat_id" ON "public"."diagram_threat_versions"("diagram_threat_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threat_versions_id" ON "public"."diagram_threat_versions"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threat_versions_threat_id" ON "public"."diagram_threat_versions"("threat_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threat_versions_version_id" ON "public"."diagram_threat_versions"("version_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threats_diagram_id" ON "public"."diagram_threats"("diagram_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threats_id" ON "public"."diagram_threats"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threats_model_id" ON "public"."diagram_threats"("model_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_threats_threat_id" ON "public"."diagram_threats"("threat_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_versions_diagram_id" ON "public"."diagram_versions"("diagram_id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_versions_id" ON "public"."diagram_versions"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagram_versions_version_number" ON "public"."diagram_versions"("version_number" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_diagram_version" ON "public"."diagram_versions"("diagram_id" ASC, "version_number" ASC);

-- CreateIndex
CREATE INDEX "ix_diagrams_created_by" ON "public"."diagrams"("created_by" ASC);

-- CreateIndex
CREATE INDEX "ix_diagrams_id" ON "public"."diagrams"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_diagrams_product_id" ON "public"."diagrams"("product_id" ASC);

-- CreateIndex
CREATE INDEX "ix_frameworks_id" ON "public"."frameworks"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_frameworks_name" ON "public"."frameworks"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_frameworks_user_id" ON "public"."frameworks"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_groups_id" ON "public"."groups"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_groups_name" ON "public"."groups"("name" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_groups_scim_external_id" ON "public"."groups"("scim_external_id" ASC);

-- CreateIndex
CREATE INDEX "ix_invitations_email" ON "public"."invitations"("email" ASC);

-- CreateIndex
CREATE INDEX "ix_invitations_id" ON "public"."invitations"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_invitations_token" ON "public"."invitations"("token" ASC);

-- CreateIndex
CREATE INDEX "ix_ldap_providers_id" ON "public"."ldap_providers"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_ldap_providers_name" ON "public"."ldap_providers"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_mitigations_framework_id" ON "public"."mitigations"("framework_id" ASC);

-- CreateIndex
CREATE INDEX "ix_mitigations_id" ON "public"."mitigations"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_mitigations_name" ON "public"."mitigations"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_mitigations_user_id" ON "public"."mitigations"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_models_id" ON "public"."models"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_notifications_created_at" ON "public"."notifications"("created_at" ASC);

-- CreateIndex
CREATE INDEX "ix_notifications_id" ON "public"."notifications"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_notifications_user_id" ON "public"."notifications"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_oidc_providers_id" ON "public"."oidc_providers"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_oidc_providers_name" ON "public"."oidc_providers"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_product_collaborators_id" ON "public"."product_collaborators"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "unique_product_user" ON "public"."product_collaborators"("product_id" ASC, "user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_products_id" ON "public"."products"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_products_name" ON "public"."products"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_products_user_id" ON "public"."products"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_scim_tokens_id" ON "public"."scim_tokens"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_scim_tokens_token_hash" ON "public"."scim_tokens"("token_hash" ASC);

-- CreateIndex
CREATE INDEX "ix_threats_framework_id" ON "public"."threats"("framework_id" ASC);

-- CreateIndex
CREATE INDEX "ix_threats_id" ON "public"."threats"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_threats_name" ON "public"."threats"("name" ASC);

-- CreateIndex
CREATE INDEX "ix_threats_user_id" ON "public"."threats"("user_id" ASC);

-- CreateIndex
CREATE INDEX "ix_user_integrations_id" ON "public"."user_integrations"("id" ASC);

-- CreateIndex
CREATE INDEX "ix_user_integrations_user_id" ON "public"."user_integrations"("user_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_user_integrations_user_type" ON "public"."user_integrations"("user_id" ASC, "type" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_users_email" ON "public"."users"("email" ASC);

-- CreateIndex
CREATE INDEX "ix_users_id" ON "public"."users"("id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_users_scim_external_id" ON "public"."users"("scim_external_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ix_users_username" ON "public"."users"("username" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "uq_users_ldap_identity" ON "public"."users"("ldap_provider" ASC, "ldap_dn" ASC);

-- AddForeignKey
ALTER TABLE "public"."ai_configs" ADD CONSTRAINT "ai_configs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."ai_conversations" ADD CONSTRAINT "ai_conversations_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."ai_messages" ADD CONSTRAINT "ai_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."api_tokens" ADD CONSTRAINT "api_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."audit_events" ADD CONSTRAINT "audit_events_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."audit_events" ADD CONSTRAINT "audit_events_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."audit_events" ADD CONSTRAINT "audit_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."component_template_mitigations" ADD CONSTRAINT "component_template_mitigations_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "public"."component_templates"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."component_template_mitigations" ADD CONSTRAINT "component_template_mitigations_mitigation_id_fkey" FOREIGN KEY ("mitigation_id") REFERENCES "public"."mitigations"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."component_template_threats" ADD CONSTRAINT "component_template_threats_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "public"."component_templates"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."component_template_threats" ADD CONSTRAINT "component_template_threats_threat_id_fkey" FOREIGN KEY ("threat_id") REFERENCES "public"."threats"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."component_templates" ADD CONSTRAINT "component_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigation_versions" ADD CONSTRAINT "diagram_mitigation_versions_diagram_mitigation_id_fkey" FOREIGN KEY ("diagram_mitigation_id") REFERENCES "public"."diagram_mitigations"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigation_versions" ADD CONSTRAINT "diagram_mitigation_versions_mitigation_id_fkey" FOREIGN KEY ("mitigation_id") REFERENCES "public"."mitigations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigation_versions" ADD CONSTRAINT "diagram_mitigation_versions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "public"."diagram_versions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigations" ADD CONSTRAINT "diagram_mitigations_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigations" ADD CONSTRAINT "diagram_mitigations_mitigation_id_fkey" FOREIGN KEY ("mitigation_id") REFERENCES "public"."mitigations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigations" ADD CONSTRAINT "fk_diagram_mitigations_model_id" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_mitigations" ADD CONSTRAINT "fk_diagram_mitigations_threat_id" FOREIGN KEY ("threat_id") REFERENCES "public"."diagram_threats"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threat_attack_techniques" ADD CONSTRAINT "diagram_threat_attack_techniques_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threat_attack_techniques" ADD CONSTRAINT "diagram_threat_attack_techniques_diagram_threat_id_fkey" FOREIGN KEY ("diagram_threat_id") REFERENCES "public"."diagram_threats"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threat_versions" ADD CONSTRAINT "diagram_threat_versions_diagram_threat_id_fkey" FOREIGN KEY ("diagram_threat_id") REFERENCES "public"."diagram_threats"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threat_versions" ADD CONSTRAINT "diagram_threat_versions_threat_id_fkey" FOREIGN KEY ("threat_id") REFERENCES "public"."threats"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threat_versions" ADD CONSTRAINT "diagram_threat_versions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "public"."diagram_versions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threats" ADD CONSTRAINT "diagram_threats_acceptance_approver_id_fkey" FOREIGN KEY ("acceptance_approver_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threats" ADD CONSTRAINT "diagram_threats_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threats" ADD CONSTRAINT "diagram_threats_threat_id_fkey" FOREIGN KEY ("threat_id") REFERENCES "public"."threats"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_threats" ADD CONSTRAINT "fk_diagram_threats_model_id" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagram_versions" ADD CONSTRAINT "diagram_versions_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagrams" ADD CONSTRAINT "diagrams_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."diagrams" ADD CONSTRAINT "diagrams_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."frameworks" ADD CONSTRAINT "frameworks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."invitations" ADD CONSTRAINT "invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."invitations" ADD CONSTRAINT "invitations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mcp_access_tokens" ADD CONSTRAINT "mcp_access_tokens_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mcp_authorization_codes" ADD CONSTRAINT "mcp_authorization_codes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mcp_pending_authorizations" ADD CONSTRAINT "mcp_pending_authorizations_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mcp_refresh_tokens" ADD CONSTRAINT "mcp_refresh_tokens_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mitigations" ADD CONSTRAINT "mitigations_framework_id_fkey" FOREIGN KEY ("framework_id") REFERENCES "public"."frameworks"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."mitigations" ADD CONSTRAINT "mitigations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."models" ADD CONSTRAINT "models_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."models" ADD CONSTRAINT "models_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "public"."diagrams"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."models" ADD CONSTRAINT "models_framework_id_fkey" FOREIGN KEY ("framework_id") REFERENCES "public"."frameworks"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."product_collaborators" ADD CONSTRAINT "product_collaborators_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."product_collaborators" ADD CONSTRAINT "product_collaborators_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."product_collaborators" ADD CONSTRAINT "product_collaborators_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."products" ADD CONSTRAINT "products_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."scim_tokens" ADD CONSTRAINT "scim_tokens_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."threats" ADD CONSTRAINT "threats_framework_id_fkey" FOREIGN KEY ("framework_id") REFERENCES "public"."frameworks"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."threats" ADD CONSTRAINT "threats_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."user_groups" ADD CONSTRAINT "user_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."user_groups" ADD CONSTRAINT "user_groups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."user_integrations" ADD CONSTRAINT "user_integrations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "public"."users" ADD CONSTRAINT "fk_users_invited_by" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

