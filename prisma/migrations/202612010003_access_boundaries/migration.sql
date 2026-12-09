BEGIN;

-- 1. Runtime roles never own tables and cannot bypass row security.
-- Deployment operators grant these roles to separate web and worker logins.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cliath_application') THEN
        CREATE ROLE cliath_application NOLOGIN NOSUPERUSER NOCREATEDB
            NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cliath_worker') THEN
        CREATE ROLE cliath_worker NOLOGIN NOSUPERUSER NOCREATEDB
            NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;

    -- Managed database administrators cannot reset these elevated attributes.
    -- Reject an unsafe pre-existing role before granting application access.
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_roles
        WHERE rolname IN ('cliath_application', 'cliath_worker')
            AND (rolsuper OR rolreplication OR rolbypassrls)
    ) THEN
        RAISE EXCEPTION 'Cliath runtime roles require SUPERUSER, REPLICATION, and BYPASSRLS to be disabled'
            USING ERRCODE = '42501';
    END IF;
END;
$$;

ALTER ROLE cliath_application NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
ALTER ROLE cliath_worker NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;

GRANT USAGE ON SCHEMA public TO cliath_application, cliath_worker;

-- The server establishes these settings inside a transaction, after verifying
-- identity. No browser header, model argument or uploaded text sets authority.
CREATE FUNCTION cliath_actor_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT nullif(current_setting('cliath.actor_id', true), '')::uuid;
$$;

CREATE FUNCTION cliath_project_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT nullif(current_setting('cliath.project_id', true), '')::uuid;
$$;

-- Only this account lookup bypasses account row filtering. Its fixed query
-- returns a boolean, never account or project content. The accounts table is
-- intentionally not FORCE RLS, so the migration owner can perform this lookup.
CREATE FUNCTION cliath_actor_has_role(required_role "AccountRole") RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.user_accounts AS account
        WHERE account.id = public.cliath_actor_id()
            AND account.role = required_role
            AND account.state = 'active'
    );
$$;

CREATE FUNCTION cliath_owns_record(consultant_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT consultant_id = public.cliath_actor_id()
        AND public.cliath_actor_has_role('consultant');
$$;

CREATE FUNCTION cliath_can_read_project(consultant_id uuid, project_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT public.cliath_owns_record(consultant_id)
        AND public.cliath_project_id() = project_id;
$$;

-- Identity is resolved by the trusted server using verified provider claims.
-- The account must already have been provisioned; there is no public signup.
CREATE FUNCTION cliath_resolve_account(
    provider_project text,
    provider_tenant text,
    provider_subject text
) RETURNS TABLE(account_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT account.id
    FROM public.user_accounts AS account
    WHERE account.identity_project = provider_project
        AND account.identity_tenant = provider_tenant
        AND account.identity_subject = provider_subject
        AND account.state = 'active';
$$;

REVOKE ALL ON FUNCTION cliath_actor_id(), cliath_project_id(),
    cliath_actor_has_role("AccountRole"), cliath_owns_record(uuid),
    cliath_can_read_project(uuid, uuid),
    cliath_resolve_account(text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION cliath_actor_id(), cliath_project_id(),
    cliath_actor_has_role("AccountRole"), cliath_owns_record(uuid),
    cliath_can_read_project(uuid, uuid) TO cliath_application, cliath_worker;
GRANT EXECUTE ON FUNCTION cliath_resolve_account(text, text, text)
    TO cliath_application;

-- 2. Ownership is carried through composite foreign keys. Project ownership
-- cannot be transferred by changing an identifier on an ordinary update.
ALTER TABLE user_accounts ADD CONSTRAINT nonnegative_project_allowance
    CHECK (maximum_open_projects >= 0 AND open_project_count >= 0);
ALTER TABLE projects ADD CONSTRAINT positive_project_version CHECK (record_version > 0);
ALTER TABLE evidence_versions ADD CONSTRAINT valid_evidence_metadata
    CHECK (version > 0 AND byte_size >= 0 AND source_sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE project_memory_entries ADD CONSTRAINT bounded_memory_entry
    CHECK (length(btrim(content)) BETWEEN 1 AND 16000);
ALTER TABLE agent_tasks ADD CONSTRAINT supported_project_task
    CHECK (task_type IN ('evidence_review', 'project_question')
        AND jsonb_typeof(input) = 'object'
        AND jsonb_typeof(checkpoint) = 'object');
ALTER TABLE usage_events ADD CONSTRAINT nonnegative_usage
    CHECK (tokens >= 0 AND cost_gbp >= 0);
CREATE UNIQUE INDEX one_task_reservation ON usage_events(task_id)
    WHERE kind = 'reserved';

CREATE FUNCTION cliath_reject_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    RAISE EXCEPTION '% is immutable; use the reviewed lifecycle workflow', TG_TABLE_NAME;
END;
$$;

CREATE FUNCTION cliath_guard_project() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF (NEW.id, NEW.consultant_id, NEW.client_workspace_id, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.consultant_id, OLD.client_workspace_id, OLD.created_at) THEN
        RAISE EXCEPTION 'Project ownership and identity are immutable';
    END IF;

    IF NEW.record_version <> OLD.record_version + 1 THEN
        RAISE EXCEPTION 'Project updates require the next record version';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER project_identity BEFORE UPDATE ON projects
    FOR EACH ROW EXECUTE FUNCTION cliath_guard_project();
CREATE TRIGGER workspace_identity BEFORE UPDATE OR DELETE ON client_workspaces
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER assigned_agent_identity BEFORE UPDATE OR DELETE ON project_agents
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER memory_history BEFORE UPDATE OR DELETE ON project_memory_entries
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER usage_history BEFORE UPDATE OR DELETE ON usage_events
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER administration_history BEFORE UPDATE OR DELETE ON administration_events
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();

-- Atomically updating the account counter serialises competing project
-- openings. The counter is not writable by either runtime role.
CREATE FUNCTION cliath_count_open_projects() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    previous_open_count integer := 0;
    next_open_count integer;
    count_change integer;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.state = 'open' THEN
        previous_open_count := 1;
    END IF;

    next_open_count := CASE WHEN NEW.state = 'open' THEN 1 ELSE 0 END;
    count_change := next_open_count - previous_open_count;

    IF count_change = 1 THEN
        UPDATE public.user_accounts AS account
        SET open_project_count = account.open_project_count + 1
        WHERE account.id = NEW.consultant_id
            AND account.role = 'consultant'
            AND account.state = 'active'
            AND account.open_project_count < account.maximum_open_projects;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Open project allowance exhausted' USING ERRCODE = 'P0001';
        END IF;
    ELSIF count_change = -1 THEN
        UPDATE public.user_accounts AS account
        SET open_project_count = account.open_project_count - 1
        WHERE account.id = NEW.consultant_id AND account.open_project_count > 0;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Open project counter is inconsistent';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER maintain_open_project_count AFTER INSERT OR UPDATE OF state ON projects
    FOR EACH ROW EXECUTE FUNCTION cliath_count_open_projects();

CREATE FUNCTION cliath_require_project_agent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.project_agents AS agent
        WHERE agent.project_id = NEW.id
            AND agent.consultant_id = NEW.consultant_id
            AND agent.client_workspace_id = NEW.client_workspace_id
    ) THEN
        RAISE EXCEPTION 'Every project requires its own assigned agent';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER exactly_one_project_agent
    AFTER INSERT OR UPDATE ON projects DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION cliath_require_project_agent();

CREATE FUNCTION cliath_check_agent_template() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.agent_template_releases AS template
        JOIN public.framework_releases AS framework
            ON framework.id = template.framework_release_id
        WHERE template.id = NEW.template_release_id
            AND template.published_at IS NOT NULL
            AND framework.published_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Project agents require a published template and framework';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER require_published_agent_template BEFORE INSERT ON project_agents
    FOR EACH ROW EXECUTE FUNCTION cliath_check_agent_template();

-- 3. Preserve the original framework's publication and immutability rules.
CREATE FUNCTION cliath_framework_child() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    publication_time timestamptz;
BEGIN
    SELECT framework.published_at INTO publication_time
    FROM public.framework_releases AS framework
    WHERE framework.id = NEW.framework_release_id FOR UPDATE;

    IF publication_time IS NOT NULL THEN
        RAISE EXCEPTION 'Published framework definitions are immutable';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER requirement_release_open BEFORE INSERT ON requirements
    FOR EACH ROW EXECUTE FUNCTION cliath_framework_child();
CREATE TRIGGER condition_release_open BEFORE INSERT ON linked_condition_definitions
    FOR EACH ROW EXECUTE FUNCTION cliath_framework_child();

CREATE FUNCTION cliath_publish_framework() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.published_at IS NOT NULL THEN
            RAISE EXCEPTION 'Load framework definitions before publication';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD.published_at IS NOT NULL OR NEW.published_at IS NULL
        OR (to_jsonb(NEW) - 'published_at') <> (to_jsonb(OLD) - 'published_at') THEN
        RAISE EXCEPTION 'Framework permits only its first publication transition';
    END IF;

    IF NEW.name <> 'Cliath' OR NEW.version <> '0.2'
        OR (SELECT count(*) FROM public.requirements WHERE framework_release_id = NEW.id) <> 36
        OR (SELECT count(*) FROM public.linked_condition_definitions WHERE framework_release_id = NEW.id) <> 82 THEN
        RAISE EXCEPTION 'Cliath v0.2 requires its original 36 requirements and 82 conditions';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER framework_publication BEFORE INSERT OR UPDATE ON framework_releases
    FOR EACH ROW EXECUTE FUNCTION cliath_publish_framework();
CREATE TRIGGER requirement_immutable BEFORE UPDATE OR DELETE ON requirements
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER condition_immutable BEFORE UPDATE OR DELETE ON linked_condition_definitions
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();
CREATE TRIGGER template_immutable BEFORE UPDATE OR DELETE ON agent_template_releases
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();

-- 4. Search indexes are derived from the same private project records.
CREATE FUNCTION cliath_update_search_vector() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    NEW.search_vector := to_tsvector('english', NEW.content);
    RETURN NEW;
END;
$$;

CREATE TRIGGER searchable_chunk BEFORE INSERT OR UPDATE ON retrieval_chunks
    FOR EACH ROW EXECUTE FUNCTION cliath_update_search_vector();
CREATE INDEX project_chunk_keywords ON retrieval_chunks USING gin(search_vector);
CREATE INDEX project_chunk_boundary ON retrieval_chunks(project_id, evidence_version_id);

-- 5. Database policies support both omitted-filter protection and explicit
-- per-project content access. Even an owner sees no private content without
-- the project's transaction context. Administrators get no content exception.
ALTER TABLE user_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_visibility ON user_accounts FOR SELECT
    USING (id = cliath_actor_id() OR cliath_actor_has_role('administrator'));

ALTER TABLE client_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_workspaces FORCE ROW LEVEL SECURITY;
CREATE POLICY private_workspace ON client_workspaces
    USING (
        cliath_owns_record(consultant_id)
        AND (cliath_project_id() IS NULL OR EXISTS (
            SELECT 1 FROM projects AS project
            WHERE project.id = cliath_project_id()
                AND project.client_workspace_id = client_workspaces.id
                AND project.consultant_id = client_workspaces.consultant_id
        ))
    ) WITH CHECK (cliath_owns_record(consultant_id));

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
CREATE POLICY private_project_metadata ON projects
    USING (cliath_owns_record(consultant_id)
        AND (cliath_project_id() IS NULL OR cliath_project_id() = id))
    WITH CHECK (cliath_owns_record(consultant_id)
        AND (cliath_project_id() IS NULL OR cliath_project_id() = id));

DO $$
DECLARE
    private_table text;
BEGIN
    FOREACH private_table IN ARRAY ARRAY[
        'project_agents', 'evidence_versions',
        'retrieval_chunks', 'agent_tasks'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', private_table);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', private_table);
        EXECUTE format(
            'CREATE POLICY project_content_boundary ON %I USING (cliath_can_read_project(consultant_id, project_id)) WITH CHECK (cliath_can_read_project(consultant_id, project_id))',
            private_table
        );
    END LOOP;
END;
$$;

ALTER TABLE project_memory_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_memory_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY private_memory_visibility ON project_memory_entries FOR SELECT
    USING (cliath_can_read_project(consultant_id, project_id));
CREATE POLICY consultant_message_origin ON project_memory_entries
    FOR INSERT TO cliath_application
    WITH CHECK (kind = 'consultant_message'
        AND cliath_can_read_project(consultant_id, project_id));
CREATE POLICY agent_message_origin ON project_memory_entries
    FOR INSERT TO cliath_worker
    WITH CHECK (kind IN ('agent_message', 'summary', 'lesson_candidate')
        AND cliath_can_read_project(consultant_id, project_id));

ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events FORCE ROW LEVEL SECURITY;
CREATE POLICY operational_usage_visibility ON usage_events FOR SELECT
    USING (cliath_actor_has_role('administrator')
        OR cliath_can_read_project(consultant_id, project_id));
CREATE POLICY application_reservation ON usage_events FOR INSERT TO cliath_application
    WITH CHECK (kind = 'reserved' AND cliath_can_read_project(consultant_id, project_id));
CREATE POLICY worker_usage ON usage_events FOR INSERT TO cliath_worker
    WITH CHECK (kind IN ('consumed', 'released')
        AND cliath_can_read_project(consultant_id, project_id));

ALTER TABLE administration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE administration_events FORCE ROW LEVEL SECURITY;
CREATE POLICY administration_visibility ON administration_events
    USING (cliath_actor_has_role('administrator'))
    WITH CHECK (administrator_id = cliath_actor_id()
        AND cliath_actor_has_role('administrator'));

ALTER TABLE framework_releases ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_framework ON framework_releases FOR SELECT
    USING (published_at IS NOT NULL);
ALTER TABLE requirements ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_requirement ON requirements FOR SELECT
    USING (EXISTS (SELECT 1 FROM framework_releases
        WHERE id = requirements.framework_release_id AND published_at IS NOT NULL));
ALTER TABLE linked_condition_definitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_condition ON linked_condition_definitions FOR SELECT
    USING (EXISTS (SELECT 1 FROM framework_releases
        WHERE id = linked_condition_definitions.framework_release_id AND published_at IS NOT NULL));
ALTER TABLE agent_template_releases ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_template ON agent_template_releases FOR SELECT
    USING (published_at IS NOT NULL AND EXISTS (SELECT 1 FROM framework_releases
        WHERE id = agent_template_releases.framework_release_id AND published_at IS NOT NULL));

-- 6. Ordinary application and worker operations have different capabilities.
GRANT SELECT ON user_accounts, client_workspaces, projects,
    framework_releases, requirements, linked_condition_definitions,
    agent_template_releases, project_agents, project_memory_entries,
    evidence_versions, retrieval_chunks, agent_tasks, usage_events,
    administration_events TO cliath_application;
GRANT INSERT ON client_workspaces, projects, project_agents, project_memory_entries
    TO cliath_application;
GRANT UPDATE(name, scope_description, state, record_version) ON projects
    TO cliath_application;
GRANT INSERT(id, consultant_id, client_workspace_id, project_id, project_agent_id,
    idempotency_key, task_type, input) ON agent_tasks TO cliath_application;
GRANT INSERT ON usage_events TO cliath_application;

GRANT SELECT ON user_accounts, client_workspaces, projects,
    framework_releases, requirements, linked_condition_definitions,
    agent_template_releases, project_agents, project_memory_entries,
    evidence_versions, retrieval_chunks, agent_tasks, usage_events TO cliath_worker;
GRANT INSERT ON project_memory_entries, retrieval_chunks, usage_events TO cliath_worker;
GRANT UPDATE(state, checkpoint) ON agent_tasks TO cliath_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cliath_application, cliath_worker;

-- 7. Administrators change allowances through this narrow audited operation.
-- Neither role receives general UPDATE access to account identity or counters.
CREATE FUNCTION cliath_set_project_allowance(target_account uuid, new_allowance integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    previous_allowance integer;
BEGIN
    IF NOT public.cliath_actor_has_role('administrator') THEN
        RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
    END IF;

    IF new_allowance < 0 THEN
        RAISE EXCEPTION 'Project allowance must be nonnegative';
    END IF;

    SELECT account.maximum_open_projects INTO previous_allowance
    FROM public.user_accounts AS account
    WHERE account.id = target_account AND account.role = 'consultant'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Consultant account unavailable';
    END IF;

    UPDATE public.user_accounts SET maximum_open_projects = new_allowance
    WHERE id = target_account;

    INSERT INTO public.administration_events (
        id, administrator_id, target_account_id, action,
        previous_allowance, new_allowance
    ) VALUES (
        gen_random_uuid(), public.cliath_actor_id(), target_account,
        'project_allowance_changed', previous_allowance, new_allowance
    );
END;
$$;

CREATE FUNCTION cliath_set_account_state(target_account uuid, requested_state "AccountState")
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT public.cliath_actor_has_role('administrator') THEN
        RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
    END IF;

    UPDATE public.user_accounts SET state = requested_state
    WHERE id = target_account AND role = 'consultant';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Consultant account unavailable';
    END IF;

    INSERT INTO public.administration_events (
        id, administrator_id, target_account_id, action
    ) VALUES (
        gen_random_uuid(), public.cliath_actor_id(), target_account,
        'account_state_' || requested_state::text
    );
END;
$$;

REVOKE ALL ON FUNCTION cliath_set_project_allowance(uuid, integer),
    cliath_set_account_state(uuid, "AccountState") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cliath_set_project_allowance(uuid, integer),
    cliath_set_account_state(uuid, "AccountState") TO cliath_application;

COMMIT;
