-- Structure of the notifications tables in production on PostgreSQL 18.7
-- (schema variamos_notifications, 2026-12-13): the schema of 2026-12-11
-- after TrashIndexes, applied when #133 was deployed on 2026-12-11, then
-- carried over unchanged by the upgrade to PostgreSQL 18.7 on 2026-12-12
-- (ADR-0049). Read on 2026-12-13 from the copy of the development kit on
-- 18.7 (copy of VariamosDB built on 2026-12-02, then
-- db/26-notifications-schema.sql and the migrations of the image of main):
-- pg_dump 18.7 --schema-only --no-owner --no-privileges -n
-- variamos_notifications, without the CREATE SCHEMA and the \restrict lines.
-- The history of the migrations: the 4 rows of production
-- (REP-2026-12-11-002), then TrashIndexes. The schema name is replaced by
-- the tests (NOT-15).
CREATE TABLE variamos_notifications.notification_templates (
    key character varying(100) NOT NULL,
    title_template text NOT NULL,
    body_template text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE variamos_notifications.notifications (
    id uuid NOT NULL,
    recipient_id character varying(100) NOT NULL,
    actor_id character varying(100),
    template_key character varying(100) NOT NULL,
    variables jsonb DEFAULT '{}'::jsonb NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    event_id character varying(128)
);
CREATE TABLE variamos_notifications.notifications_migrations (
    id integer NOT NULL,
    "timestamp" bigint NOT NULL,
    name character varying NOT NULL
);
CREATE SEQUENCE variamos_notifications.notifications_migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE variamos_notifications.notifications_migrations_id_seq OWNED BY variamos_notifications.notifications_migrations.id;
CREATE TABLE variamos_notifications.user_preferences (
    user_id character varying(100) NOT NULL,
    email_enabled boolean DEFAULT true NOT NULL,
    in_app_enabled boolean DEFAULT true NOT NULL,
    muted_event_types text[] DEFAULT '{}'::text[] NOT NULL
);
ALTER TABLE ONLY variamos_notifications.notifications_migrations ALTER COLUMN id SET DEFAULT nextval('variamos_notifications.notifications_migrations_id_seq'::regclass);
ALTER TABLE ONLY variamos_notifications.notifications_migrations
    ADD CONSTRAINT "PK_5c60eee1a6507fd1c8208013dfc" PRIMARY KEY (id);
ALTER TABLE ONLY variamos_notifications.notification_templates
    ADD CONSTRAINT notification_templates_pkey PRIMARY KEY (key);
ALTER TABLE ONLY variamos_notifications.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);
ALTER TABLE ONLY variamos_notifications.user_preferences
    ADD CONSTRAINT user_preferences_pkey PRIMARY KEY (user_id);
CREATE INDEX idx_notifications_deleted_at ON variamos_notifications.notifications USING btree (deleted_at) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX idx_notifications_event_recipient ON variamos_notifications.notifications USING btree (event_id, recipient_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_notifications_inbox ON variamos_notifications.notifications USING btree (recipient_id, created_at) WHERE (deleted_at IS NULL);
CREATE INDEX idx_notifications_is_read ON variamos_notifications.notifications USING btree (is_read) WHERE (is_read = false);
CREATE INDEX idx_notifications_purge ON variamos_notifications.notifications USING btree (deleted_at) WHERE (deleted_at IS NOT NULL);
CREATE INDEX idx_notifications_recipient ON variamos_notifications.notifications USING btree (recipient_id);
CREATE INDEX idx_notifications_template_key ON variamos_notifications.notifications USING btree (template_key);
CREATE INDEX idx_notifications_trash ON variamos_notifications.notifications USING btree (recipient_id, created_at) WHERE (deleted_at IS NOT NULL);
INSERT INTO variamos_notifications.notifications_migrations (id, "timestamp", name) VALUES
    (1, 1792281600000, 'Baseline1792281600000'),
    (2, 1793577600000, 'InboxIndex1793577600000'),
    (3, 1794268800000, 'NotificationEventId1794268800000'),
    (4, 1794268800001, 'NotificationTemplates1794268800001'),
    (5, 1796947200000, 'TrashIndexes1796947200000');
SELECT pg_catalog.setval('variamos_notifications.notifications_migrations_id_seq', 5, true);
