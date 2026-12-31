-- ============================================================
-- Ads by Shoaib — Business dashboard schema
-- Run once in Supabase → SQL Editor.
-- Safe to re-run: every statement is IF NOT EXISTS / OR REPLACE.
-- ============================================================

-- ── Settings (single row, id is always 1) ───────────────────

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  business_name text not null default 'Ads by Shoaib',
  business_email text default 'hello@adsbyshoaib.com',
  business_phone text default '+92 301 7461642',
  business_address text default 'Multan, Punjab, Pakistan',
  default_currency text not null default 'PKR',
  -- Tax defaults for NEW documents; each document stores its own snapshot
  tax_enabled boolean not null default false,
  tax_name text not null default 'GST',
  tax_rate numeric(5,2) not null default 0,
  invoice_prefix text not null default 'INV',
  quote_prefix text not null default 'QUO',
  proposal_prefix text not null default 'PRO',
  agreement_prefix text not null default 'AGR',
  payment_terms text default 'Payment due within 14 days of invoice date.',
  bank_details text,
  updated_at timestamptz not null default now()
);

insert into settings (id) values (1) on conflict (id) do nothing;

-- Safe to run against an already-existing settings table.
alter table settings add column if not exists proposal_prefix text not null default 'PRO';
alter table settings add column if not exists agreement_prefix text not null default 'AGR';

-- ── Clients ─────────────────────────────────────────────────

create table if not exists clients (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,                    -- company or individual
  contact_person text,
  email text,
  phone text,
  address text,
  country text,
  currency text,                         -- preferred billing currency
  notes text,
  is_active boolean not null default true
);

create index if not exists clients_name_idx on clients (name);

-- A client's own separate projects/companies, defined once here and
-- picked from when building a Proposal, instead of retyping the same
-- project names every time. A Proposal's own proposal_projects row is
-- still its own copy (name/scope frozen at pick time) — this table is
-- just the source Shoaib picks from, not a live link.
create table if not exists client_projects (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients (id) on delete cascade,
  name text not null,
  notes text,
  sort_order int not null default 0
);

-- Per-business posting style guide (emoji use, tone, language, do's and
-- don'ts) — read by the social MCP tools and folded into caption-writing so
-- Claude follows each business's voice without being told every time.
alter table client_projects add column if not exists posting_instructions text;

create index if not exists client_projects_parent_idx on client_projects (client_id);

alter table client_projects enable row level security;

-- ── Services catalog (line items for quotes/invoices) ───────
-- Distinct from the website's Services pages, which live in Sanity:
-- those are marketing copy; these are priced, billable items.

create table if not exists catalog_items (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  description text,
  unit text not null default 'month',    -- month / project / hour / item
  default_rate numeric(12,2) not null default 0,  -- "Standard Rate" in the UI — Shoaib's own reference figure
  currency text not null default 'PKR',
  is_active boolean not null default true,
  sort_order int not null default 0,
  -- A bundle is still just a catalog_items row (same name/rate/unit
  -- shape, so it drops into every "fill from catalog" dropdown with zero
  -- extra code) — is_bundle just means its price is a package price, and
  -- catalog_bundle_members below lists what's actually included, for
  -- Shoaib's own reference and the auto-filled description.
  is_bundle boolean not null default false,
  -- Whether picking this into a Proposal line defaults it to Monthly
  -- Retainer or One-time/Fixed — explicit rather than inferred from unit,
  -- since "per project" doesn't always mean one-time. Single Services
  -- only; bundles keep inferring from unit (CatalogForm hides the field
  -- for them) to avoid a second recurrence concept on top of the bundle
  -- price/members already there.
  billing_type text not null default 'one_time'
    check (billing_type in ('monthly','one_time'))
);

-- Reverted 2026-08-27 — Shoaib negotiates on the document total, not a
-- second per-item rate. Safe to run against an already-existing table
-- that still has the column from the brief window it existed.
alter table catalog_items drop column if exists discounted_rate;

alter table catalog_items add column if not exists is_bundle boolean not null default false;

alter table catalog_items add column if not exists billing_type text not null default 'one_time'
  check (billing_type in ('monthly','one_time'));
-- Backfill existing rows sensibly from their unit rather than leaving
-- every pre-existing service defaulted to one_time.
update catalog_items set billing_type = 'monthly' where unit = 'month';

-- Countable services (e.g. Social Media Management = 16 posts). When
-- count_label is set, a Proposal line picked from this item shows a
-- "<label> per month" stepper instead of Qty/Rate: the number lives in the
-- line's description text (first "<n> ... <label>"), Qty stays 1, and the
-- rate stays the catalog rate — deals are settled with the total discount.
alter table catalog_items add column if not exists count_label text;
alter table catalog_items add column if not exists count_default int;

alter table proposal_items add column if not exists is_complimentary boolean not null default false;
alter table quotation_items add column if not exists is_complimentary boolean not null default false;
alter table invoice_items add column if not exists is_complimentary boolean not null default false;

-- A bundle can't include another bundle (checked in the app, not here)
-- — keeps "what's included" a flat, one-level list.
create table if not exists catalog_bundle_members (
  bundle_id uuid not null references catalog_items (id) on delete cascade,
  member_id uuid not null references catalog_items (id) on delete cascade,
  primary key (bundle_id, member_id)
);

alter table catalog_bundle_members enable row level security;

-- ── Document numbering ──────────────────────────────────────
-- Sequential per type per year, e.g. INV-2026-001.
-- A counters table + locking function keeps the sequence gap-free
-- even if two documents are created at the same moment.

create table if not exists document_counters (
  doc_type text not null,                -- 'invoice' | 'quotation'
  year int not null,
  last_number int not null default 0,
  primary key (doc_type, year)
);

create or replace function next_document_number(p_doc_type text, p_year int)
returns int
language plpgsql
as $$
declare
  v_next int;
begin
  insert into document_counters (doc_type, year, last_number)
  values (p_doc_type, p_year, 1)
  on conflict (doc_type, year)
    do update set last_number = document_counters.last_number + 1
  returning last_number into v_next;

  return v_next;
end;
$$;

-- ── Proposals ───────────────────────────────────────────────
-- Client-capturing funnel: Proposal (this) → prospect accepts, which IS
-- the agreement (no separate contract/signing step in v1 — the terms
-- below become binding on acceptance) → Onboarding intake. client_id is
-- nullable because a proposal is often sent to someone who isn't a Client
-- row yet; prospect_name/email/business are the source of truth until
-- acceptance auto-creates (or links to an existing) client.

create table if not exists proposals (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  number text not null unique,
  client_id uuid references clients (id) on delete set null,
  prospect_name text not null,
  prospect_email text not null,
  prospect_business text,
  status text not null default 'draft'
    check (status in ('draft','sent','viewed','accepted','declined','expired')),
  -- Narrative sections — the "solution-based, not a fixed package" pitch.
  situation text,
  proposed_solution text,
  scope_of_work text,
  currency text not null default 'PKR',
  -- A client-specific break on the whole document, applied to the
  -- subtotal before tax — separate from any per-line rate, since Shoaib
  -- prices line items at his standard rate and negotiates on the total.
  discount_enabled boolean not null default false,
  discount_type text not null default 'percentage'
    check (discount_type in ('percentage','fixed')),
  discount_value numeric(12,2) not null default 0,
  discount_amount numeric(12,2) not null default 0,
  tax_enabled boolean not null default false,
  tax_name text not null default 'GST',
  tax_rate numeric(5,2) not null default 0,
  -- Estimated international-transaction surcharge Pakistani accounts get
  -- charged on international card purchases (tool subscriptions billed
  -- in foreign currency) — applied to tool line items only, on top of
  -- the tax above, not discountable. The rate drifts with the bank, so
  -- it's editable per proposal rather than a fixed constant.
  tools_tax_enabled boolean not null default false,
  tools_tax_rate numeric(5,2) not null default 18,
  tools_tax_amount numeric(12,2) not null default 0,
  subtotal numeric(12,2) not null default 0,
  tax_amount numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  terms text,                            -- becomes binding once accepted
  access_token text not null unique,
  sent_at timestamptz,
  viewed_at timestamptz,
  accepted_at timestamptz,
  declined_at timestamptz,
  -- Simple in-app e-signature captured on acceptance.
  signer_name text,
  signed_at timestamptz,
  signer_ip text
);

-- Safe to run against an already-existing proposals table.
alter table proposals add column if not exists discount_enabled boolean not null default false;
alter table proposals add column if not exists discount_type text not null default 'percentage'
  check (discount_type in ('percentage','fixed'));
alter table proposals add column if not exists discount_value numeric(12,2) not null default 0;
alter table proposals add column if not exists discount_amount numeric(12,2) not null default 0;
alter table proposals add column if not exists tools_tax_enabled boolean not null default false;
alter table proposals add column if not exists tools_tax_rate numeric(5,2) not null default 18;
alter table proposals add column if not exists tools_tax_amount numeric(12,2) not null default 0;

create index if not exists proposals_client_idx on proposals (client_id);
create index if not exists proposals_status_idx on proposals (status);
create index if not exists proposals_token_idx on proposals (access_token);

-- One client's proposal can cover more than one project or company (e.g.
-- a client who owns two separate businesses) — each gets its own name,
-- own short scope note, and its own line items below, while pricing,
-- discount/tax, and accept/sign still happen once for the whole proposal.
-- Optional: a proposal with none of these behaves exactly as a single
-- flat proposal always has.
create table if not exists proposal_projects (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references proposals (id) on delete cascade,
  name text not null,
  scope_of_work text,
  sort_order int not null default 0
);

create index if not exists proposal_projects_parent_idx on proposal_projects (proposal_id);

-- Complimentary lines: shown with their full value and a "Complimentary"
-- label, but never counted in subtotal, discount, tax, or total.

create table if not exists proposal_items (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references proposals (id) on delete cascade,
  catalog_item_id uuid references catalog_items (id) on delete set null,
  description text not null,
  quantity numeric(10,2) not null default 1,
  rate numeric(12,2) not null default 0,
  -- Purely presentational grouping on the client-facing document —
  -- doesn't change the maths, just tells the client which lines recur
  -- monthly vs. which are a one-off setup/fixed charge.
  billing_type text not null default 'one_time'
    check (billing_type in ('monthly','one_time')),
  -- 'tool' = a third-party subscription Shoaib is passing through
  -- (Claude Pro, Canva, ad tools, etc.) — separate section on the
  -- document from his own 'service' fees, and the only kind of line the
  -- international-transaction tax estimate above applies to.
  item_type text not null default 'service'
    check (item_type in ('service','tool')),
  -- Null = general/shared, not tied to one project.
  project_id uuid references proposal_projects (id) on delete cascade,
  amount numeric(12,2) not null default 0,
  sort_order int not null default 0
);

-- Safe to run against an already-existing proposal_items table.
alter table proposal_items add column if not exists billing_type text not null default 'one_time'
  check (billing_type in ('monthly','one_time'));
alter table proposal_items add column if not exists item_type text not null default 'service'
  check (item_type in ('service','tool'));
alter table proposal_items add column if not exists project_id uuid
  references proposal_projects (id) on delete cascade;

create index if not exists proposal_items_parent_idx on proposal_items (proposal_id);

-- ── Onboarding intakes ──────────────────────────────────────
-- One per accepted proposal — a structured, client-facing form (not just
-- internal notes) so the client hands over what's needed without a back
-- and forth. access_token gives the client a no-login link, same pattern
-- as proposals.

create table if not exists onboarding_intakes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  proposal_id uuid not null references proposals (id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  access_token text not null unique,
  status text not null default 'pending' check (status in ('pending','submitted')),
  business_overview text,
  current_channels text,
  goals text,
  brand_assets_links text,
  access_notes text,
  additional_notes text,
  submitted_at timestamptz
);

create index if not exists onboarding_intakes_proposal_idx on onboarding_intakes (proposal_id);
create index if not exists onboarding_intakes_token_idx on onboarding_intakes (access_token);

-- ── Client intakes ──────────────────────────────────────────
-- On-demand information requests Shoaib sends a client (via link /
-- WhatsApp / email) to collect what's needed to set their social accounts
-- up: business details, competitors, brand assets, and so on. Unlike
-- onboarding_intakes (auto-created when an agreement is signed), these are
-- created by hand for any client at any time. Uploaded files live in
-- S3-compatible object storage (Cloudflare R2 / Backblaze B2 / Storj) —
-- only their metadata is kept here in `assets`.
create table if not exists client_intakes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Optional link to a client record; a business name is always captured
  -- so an intake can be sent before a formal client row exists.
  client_id uuid references clients (id) on delete set null,
  business_name text not null,
  access_token text not null unique,
  status text not null default 'pending' check (status in ('pending','submitted')),
  -- The client can keep editing their submission until Shoaib locks it from
  -- the dashboard; once locked, the public form is read-only.
  locked boolean not null default false,
  -- Collected fields — all optional, the client fills what they can.
  contact_name text,
  contact_emails text,
  contact_phone text,
  address text,
  website text,
  social_handles text,
  competitors text,
  target_audience text,
  brand_notes text,           -- colours, fonts, voice, do's and don'ts
  account_access_notes text,  -- existing accounts / who currently has access
  brand_asset_links text,     -- Drive / Dropbox / WeTransfer links
  -- Files uploaded straight to object storage: [{ key, name, size, type,
  -- kind }] — kind is "logo" or "media".
  assets jsonb not null default '[]'::jsonb,
  additional_notes text,
  -- Richer intake fields (added 2026-08-28 for the multi-step form). All
  -- optional text; multi-value ones are stored comma-separated.
  contact_role text,        -- designation
  whatsapp text,
  registered_name text,     -- client's registered business name
  operating_days text,      -- "Mon, Tue, ..."
  hours_open text,
  hours_close text,
  service_areas text,       -- cities / regions, comma-separated
  landmark text,
  brand_colors text,        -- hex values, comma-separated
  platforms text,           -- preferred social platforms, comma-separated
  master_email text,        -- master Gmail for asset assignment
  submitted_at timestamptz
);

create index if not exists client_intakes_client_idx on client_intakes (client_id);
create index if not exists client_intakes_token_idx on client_intakes (access_token);

alter table client_intakes enable row level security;

-- Safe to run against an already-existing client_intakes table.
alter table client_intakes add column if not exists locked boolean not null default false;
alter table client_intakes add column if not exists contact_role text;
alter table client_intakes add column if not exists whatsapp text;
alter table client_intakes add column if not exists registered_name text;
alter table client_intakes add column if not exists operating_days text;
alter table client_intakes add column if not exists hours_open text;
alter table client_intakes add column if not exists hours_close text;
alter table client_intakes add column if not exists service_areas text;
alter table client_intakes add column if not exists landmark text;
alter table client_intakes add column if not exists brand_colors text;
alter table client_intakes add column if not exists platforms text;
alter table client_intakes add column if not exists master_email text;

-- ── Agreements ──────────────────────────────────────────────
-- Generated automatically when a proposal is accepted. content is a
-- FROZEN snapshot (rendered from lib/dashboard/agreement-template.ts at
-- creation time) — same immutability rule as tax/currency snapshots on
-- quotations/invoices below: editing the master template later must never
-- rewrite an agreement a client has already been sent or has signed.

create table if not exists agreements (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  number text not null unique,
  proposal_id uuid not null references proposals (id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  -- Legacy frozen text blob — agreements created before clauses existed
  -- keep rendering from this, untouched, forever (documents are
  -- snapshots). New agreements populate `clauses` instead and leave this
  -- null.
  content text,
  -- Structured, editable clauses: [{ title, body, showInvestmentSummary? }].
  -- Lets Shoaib edit wording and add clauses per agreement, and anchors
  -- the Investment Summary to whichever clause it's most relevant to
  -- (Fees & Payment, by default) instead of a disconnected block above
  -- the whole document. Null on legacy rows.
  clauses jsonb,
  status text not null default 'draft'
    check (status in ('draft','sent','viewed','signed','declined')),
  access_token text not null unique,
  sent_at timestamptz,
  viewed_at timestamptz,
  signed_at timestamptz,
  declined_at timestamptz,
  signer_name text,
  signer_ip text
);

create index if not exists agreements_proposal_idx on agreements (proposal_id);
create index if not exists agreements_client_idx on agreements (client_id);
create index if not exists agreements_token_idx on agreements (access_token);

alter table agreements alter column content drop not null;
alter table agreements add column if not exists clauses jsonb;

-- ── Quotations ──────────────────────────────────────────────
-- tax_enabled / tax_rate / currency are SNAPSHOTS taken when the
-- document is created. Changing settings later must never rewrite
-- the totals on a document already sent to a client.

create table if not exists quotations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  number text not null unique,
  client_id uuid not null references clients (id) on delete restrict,
  status text not null default 'draft'
    check (status in ('draft','sent','accepted','rejected','expired')),
  issue_date date not null default current_date,
  valid_until date,
  currency text not null default 'PKR',
  discount_enabled boolean not null default false,
  discount_type text not null default 'percentage'
    check (discount_type in ('percentage','fixed')),
  discount_value numeric(12,2) not null default 0,
  discount_amount numeric(12,2) not null default 0,
  tax_enabled boolean not null default false,
  tax_name text not null default 'GST',
  tax_rate numeric(5,2) not null default 0,
  subtotal numeric(12,2) not null default 0,
  tax_amount numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  notes text,
  terms text,
  accepted_at timestamptz,
  rejected_at timestamptz
);

-- Safe to run against an already-existing quotations table.
alter table quotations add column if not exists discount_enabled boolean not null default false;
alter table quotations add column if not exists discount_type text not null default 'percentage'
  check (discount_type in ('percentage','fixed'));
alter table quotations add column if not exists discount_value numeric(12,2) not null default 0;
alter table quotations add column if not exists discount_amount numeric(12,2) not null default 0;

create index if not exists quotations_client_idx on quotations (client_id);
create index if not exists quotations_status_idx on quotations (status);

create table if not exists quotation_items (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references quotations (id) on delete cascade,
  catalog_item_id uuid references catalog_items (id) on delete set null,
  description text not null,
  quantity numeric(10,2) not null default 1,
  rate numeric(12,2) not null default 0,
  amount numeric(12,2) not null default 0,
  sort_order int not null default 0
);

create index if not exists quotation_items_parent_idx on quotation_items (quotation_id);

-- ── Invoices ────────────────────────────────────────────────

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  number text not null unique,
  client_id uuid not null references clients (id) on delete restrict,
  -- Set when an invoice is generated from an accepted quotation
  quotation_id uuid references quotations (id) on delete set null,
  status text not null default 'draft'
    check (status in ('draft','sent','partially_paid','paid','overdue','cancelled')),
  issue_date date not null default current_date,
  due_date date,
  currency text not null default 'PKR',
  tax_enabled boolean not null default false,
  tax_name text not null default 'GST',
  tax_rate numeric(5,2) not null default 0,
  subtotal numeric(12,2) not null default 0,
  tax_amount numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  amount_paid numeric(12,2) not null default 0,
  notes text,
  terms text,
  sent_at timestamptz,
  paid_at timestamptz
);

create index if not exists invoices_client_idx on invoices (client_id);
create index if not exists invoices_status_idx on invoices (status);

create table if not exists invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices (id) on delete cascade,
  catalog_item_id uuid references catalog_items (id) on delete set null,
  description text not null,
  quantity numeric(10,2) not null default 1,
  rate numeric(12,2) not null default 0,
  amount numeric(12,2) not null default 0,
  sort_order int not null default 0
);

create index if not exists invoice_items_parent_idx on invoice_items (invoice_id);

-- ── Payments (supports partial payment) ─────────────────────

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  invoice_id uuid not null references invoices (id) on delete cascade,
  amount numeric(12,2) not null,
  paid_at date not null default current_date,
  method text,                            -- bank transfer / cash / Wise / etc.
  reference text,
  notes text
);

create index if not exists payments_invoice_idx on payments (invoice_id);

-- ── Row Level Security ──────────────────────────────────────
-- Enabled with no policies: the anon key can reach nothing. The
-- dashboard reads and writes server-side with the service_role key,
-- behind its own auth check, so no client ever queries these directly.

alter table settings enable row level security;
alter table clients enable row level security;
alter table catalog_items enable row level security;
alter table document_counters enable row level security;
alter table proposals enable row level security;
alter table proposal_projects enable row level security;
alter table proposal_items enable row level security;
alter table agreements enable row level security;
alter table onboarding_intakes enable row level security;
alter table quotations enable row level security;
alter table quotation_items enable row level security;
alter table invoices enable row level security;
alter table invoice_items enable row level security;
alter table payments enable row level security;

-- ── Password vault (zero-knowledge) ─────────────────────────
-- A NordPass-style vault for client credentials. EVERYTHING sensitive is
-- encrypted in the BROWSER (AES-256-GCM) with a key that never touches the
-- server — Supabase only ever stores ciphertext and wrapped keys, so a DB
-- leak exposes nothing usable. See lib/vault-crypto.ts.

-- Single row (id = 1): the crypto material needed to unlock. The data key
-- is wrapped twice — once by the master password, once by a recovery key
-- shown to Shoaib only at setup. None of these are secret on their own.
create table if not exists vault_meta (
  id int primary key default 1 check (id = 1),
  created_at timestamptz not null default now(),
  salt text not null,
  iterations int not null,
  wrapped_dk text not null,
  wrapped_dk_iv text not null,
  wrapped_dk_recovery text not null,
  wrapped_dk_recovery_iv text not null
);

alter table vault_meta enable row level security;

create table if not exists vault_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Non-secret, for listing/linking only.
  client_id uuid references clients (id) on delete set null,
  title text not null,
  service text,
  -- The encrypted payload: { username, password, totp, backupCodes,
  -- recoveryEmail, recoveryPhone, securityQa, url, notes }. Opaque to the
  -- server.
  ciphertext text not null,
  iv text not null
);

create index if not exists vault_entries_client_idx on vault_entries (client_id);

alter table vault_entries enable row level security;

-- ── Rate limiting ───────────────────────────────────────────
-- Shared, atomic per-key request counter for public endpoints (contact,
-- newsletter, intake uploads) — serverless instances don't share memory,
-- so the limiter lives in the DB. check_rate_limit() increments (or resets
-- once the window passes) and returns whether the request is allowed.
create table if not exists rate_limits (
  key text primary key,
  count int not null default 0,
  window_start timestamptz not null default now()
);

alter table rate_limits enable row level security;

create or replace function check_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
as $$
declare
  v_count int;
begin
  insert into rate_limits (key, count, window_start)
  values (p_key, 1, now())
  on conflict (key) do update set
    count = case
      when rate_limits.window_start < now() - make_interval(secs => p_window_seconds) then 1
      else rate_limits.count + 1
    end,
    window_start = case
      when rate_limits.window_start < now() - make_interval(secs => p_window_seconds) then now()
      else rate_limits.window_start
    end
  returning count into v_count;

  return v_count <= p_limit;
end;
$$;

-- ── Social poster ───────────────────────────────────────────
-- Shoaib is admin on every client's Facebook Page himself, so ONE personal
-- Facebook login (stored here) is enough to discover every Page he manages
-- via the Graph API's /me/accounts — no per-client OAuth needed. Tokens are
-- encrypted at rest with a server-held key (lib/social-crypto.ts) — this is
-- NOT the zero-knowledge vault (vault_meta/vault_entries): those need
-- Shoaib's master password to decrypt, which would block unattended
-- scheduled posting, so these use a plain server-side key instead.

create table if not exists social_connections (
  id int primary key default 1 check (id = 1),
  fb_user_id text,
  fb_user_token_encrypted text,        -- long-lived User Access Token
  fb_token_expires_at timestamptz,
  connected_at timestamptz,
  -- Same idea for LinkedIn: Shoaib's own login discovers every Company Page
  -- he administers via /organizationAcls, instead of per-client OAuth.
  li_user_token_encrypted text,
  li_token_expires_at timestamptz,
  li_connected_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table social_connections add column if not exists li_user_token_encrypted text;
alter table social_connections add column if not exists li_token_expires_at timestamptz;
alter table social_connections add column if not exists li_connected_at timestamptz;

-- Row 2 = a second Facebook profile that can discover more client Pages
-- (2026-10-01). Row 1 stays Shoaib's own login (and carries LinkedIn).
alter table social_connections drop constraint if exists social_connections_id_check;
alter table social_connections add constraint social_connections_id_check check (id in (1, 2));

-- One row per PROJECT (client_projects, not clients) per connected platform
-- account — a client can run several separate businesses (e.g. Ahmed
-- Jahanzaib Shah runs both "Tad Pharma" and "Meezab Z International"), each
-- with its own Facebook Page/Instagram/LinkedIn, so the connection belongs
-- to the specific project, not the umbrella client. A client's Facebook
-- Page + its linked Instagram Business Account share one row's discovery,
-- but are stored as separate rows here since they post independently.
-- Every client that wants social posting needs at least one client_projects
-- row (even if it's just their own name) — there's no client-level fallback.
create table if not exists client_social_accounts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  project_id uuid not null references client_projects (id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'linkedin', 'tiktok')),
  label text not null,                 -- e.g. the Page/account display name
  external_id text not null,           -- Page id / IG Business Account id / LinkedIn URN / TikTok open_id
  access_token_encrypted text not null,
  -- TikTok tokens expire (~24h) and must be refreshed via refresh_token —
  -- unlike Meta's long-lived Page tokens / LinkedIn's member token, which
  -- don't, so this stays null for every other platform.
  refresh_token_encrypted text,
  token_expires_at timestamptz,        -- null = doesn't expire (Meta long-lived Page tokens)
  is_active boolean not null default true
);

-- Widen the platform CHECK and add refresh_token_encrypted on a database
-- that already had this table before TikTok support landed (2026-09-15) —
-- `create table if not exists` above only applies to a brand-new database.
alter table client_social_accounts drop constraint if exists client_social_accounts_platform_check;
alter table client_social_accounts add constraint client_social_accounts_platform_check
  check (platform in ('facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'pinterest'));
alter table client_social_accounts add column if not exists refresh_token_encrypted text;
-- Facebook/Instagram via a Page: which Facebook profile's login gave the
-- token (set on every reconnect), so a blocked-login alert names the profile
-- to fix (2026-10-28).
alter table client_social_accounts add column if not exists fb_login_name text;

-- One-time rename from the original client_id design (2026-09-10) — tables
-- were empty when this landed, so this is mostly future-proofing if it's
-- ever re-run against a database that still has the old shape.
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'client_social_accounts' and column_name = 'client_id') then
    alter table client_social_accounts drop constraint if exists client_social_accounts_client_id_fkey;
    alter table client_social_accounts rename column client_id to project_id;
    alter table client_social_accounts add constraint client_social_accounts_project_id_fkey
      foreign key (project_id) references client_projects (id) on delete cascade;
  end if;
end $$;

create index if not exists client_social_accounts_project_idx on client_social_accounts (project_id);
alter table client_social_accounts enable row level security;

-- A queued post. Uploaded via the dashboard with a date-bearing filename;
-- Claude (via the MCP server) reads the image, writes the caption, and
-- moves status from 'pending_caption' to 'scheduled'. The cron in
-- app/api/social/cron then fires anything due and moves it to 'posted' /
-- 'failed'. Platforms aren't chosen per-post — publishing targets every
-- active client_social_accounts row for that PROJECT (Shoaib's decision:
-- keep it simple, one image goes everywhere that project is connected).
create table if not exists scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  project_id uuid not null references client_projects (id) on delete cascade,
  media_key text not null,             -- R2 object key
  original_filename text not null,
  caption text,
  scheduled_at timestamptz,            -- null until Claude sets it (parsed from filename)
  status text not null default 'pending_caption'
    check (status in ('pending_caption', 'scheduled', 'posted', 'failed')),
  result jsonb,                        -- per-platform post ids / error messages
  posted_at timestamptz,
  -- null = every active connected account for the project (original,
  -- still-default behavior); otherwise restricts publishing to just these
  -- platforms, e.g. {'tiktok'} — set from the Planner's upload modal.
  target_platforms text[]
);

alter table scheduled_posts add column if not exists target_platforms text[];

-- Reels (2026-10-02): post_type 'reel' = media_key is a video posted as a
-- Facebook/Instagram Reel, with an optional cover image. 'story' is
-- reserved for Stories.
alter table scheduled_posts add column if not exists post_type text not null default 'post';
alter table scheduled_posts drop constraint if exists scheduled_posts_post_type_check;
alter table scheduled_posts add constraint scheduled_posts_post_type_check check (post_type in ('post', 'reel', 'story', 'video'));
-- Videos (2026-10-15): post_type 'video' = a landscape/long video for
-- YouTube, Facebook and TikTok. video_title is YouTube's title (Reels use it
-- too when they go to YouTube as a Short); video_privacy is YouTube's
-- public/unlisted/private. cover_key doubles as the video's thumbnail.
alter table scheduled_posts add column if not exists video_title text;
alter table scheduled_posts add column if not exists video_privacy text;
alter table scheduled_posts add column if not exists cover_key text;

do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'scheduled_posts' and column_name = 'client_id') then
    alter table scheduled_posts drop constraint if exists scheduled_posts_client_id_fkey;
    alter table scheduled_posts rename column client_id to project_id;
    alter table scheduled_posts add constraint scheduled_posts_project_id_fkey
      foreign key (project_id) references client_projects (id) on delete cascade;
  end if;
end $$;

create index if not exists scheduled_posts_status_idx on scheduled_posts (status, scheduled_at);
create index if not exists scheduled_posts_project_idx on scheduled_posts (project_id);

-- API Vault: operational API credentials (Google Ads, Meta Marketing API,
-- GA4, GTM, GSC, GMB, etc.) that an MCP server will later read to make live
-- API calls on Shoaib's behalf. Deliberately NOT the zero-knowledge vault
-- (lib/vault-crypto.ts) — that requires a master password to decrypt in the
-- browser, which defeats an automated MCP reading these unattended. Instead
-- this follows the same server-held-key pattern as client_social_accounts:
-- each field's value is individually AES-256-GCM encrypted with
-- API_VAULT_ENCRYPTION_KEY (lib/api-vault-crypto.ts) before storage. Field
-- NAMES are plaintext JSONB keys (not secret) so the list view can show
-- which fields exist without decrypting anything.
create table if not exists api_credentials (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  service text not null,               -- e.g. 'google_ads', 'meta_marketing', 'custom'
  label text not null,                 -- display name, e.g. "Google Ads — Ads by Shoaib"
  fields jsonb not null default '{}',  -- { "<field name>": "<AES-256-GCM ciphertext, base64>" }
  notes text,
  is_active boolean not null default true
);

create index if not exists api_credentials_service_idx on api_credentials (service);
alter table api_credentials enable row level security;

-- ── Remote MCP server OAuth (Claude web/mobile custom connector) ────────
-- A minimal, single-tenant OAuth 2.1 authorization server backing
-- app/api/mcp — lets Claude.ai (web/mobile/desktop, not just Claude Code)
-- connect to the same social-poster tools the local stdio MCP server
-- (mcp/index.ts) exposes. Access tokens are short-lived HMAC-signed opaque
-- strings verified without a DB read (lib/mcp-oauth.ts) — only
-- authorization codes and refresh tokens need a table, since those must be
-- revocable/single-use. There's no separate "user" concept: the only human
-- who can ever reach the /authorize consent screen is whoever is already
-- logged into /dashboard (lib/dashboard/auth.ts), so a client that
-- completes the OAuth dance is implicitly Shoaib.

create table if not exists mcp_oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

create table if not exists mcp_oauth_codes (
  code text primary key,
  client_id text not null references mcp_oauth_clients (client_id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  expires_at timestamptz not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists mcp_oauth_refresh_tokens (
  token text primary key,
  client_id text not null references mcp_oauth_clients (client_id) on delete cascade,
  expires_at timestamptz not null,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists mcp_oauth_codes_expires_idx on mcp_oauth_codes (expires_at);
create index if not exists mcp_oauth_refresh_tokens_expires_idx on mcp_oauth_refresh_tokens (expires_at);

-- ── Per-project knowledge base ───────────────────────────────
-- Grounds Claude (via the kb_* MCP tools) in a client's real business
-- instead of guessing — deliberately NOT exposed anywhere in the dashboard
-- UI (Shoaib: "beshak kahen nazar na aye lakin mcp mai zaror reflect ho").
-- Read AND write through MCP (local stdio + remote connector) so it can be
-- maintained from Claude web too. Personal/dashboard data, never wired into
-- the Socially Snap or Graphic Studio SaaS products.

-- Free-form docs per project. doc_type is an open slug-like string (not a
-- CHECK list, so new categories don't need a migration); well-known types:
-- nap, brand_position, icp, pain_points, graphic_rules, system_rules,
-- marketing_doc (many, one per slug), memory. NAP (name/address/phone) must
-- come from the brand's OFFICIAL WEBSITE, never product PDFs/labels.
create table if not exists project_knowledge_docs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  doc_type text not null,
  slug text not null default 'main',
  title text not null,
  content text not null,               -- markdown
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, doc_type, slug)
);
alter table project_knowledge_docs enable row level security;

-- Cross-brand rules/instructions (how to use the knowledge, how to design
-- images, where NAP comes from…) — returned first by kb_get_brief.
create table if not exists kb_global_docs (
  slug text primary key,
  title text not null,
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table kb_global_docs enable row level security;

-- Exact per-product data (composition, indications, dosage, packing) taken
-- verbatim from manufacturer literature — never invented — so a generation
-- or chat call quotes real facts instead of hallucinating. One row per SKU.
create table if not exists project_products (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  name text not null,
  slug text not null,
  category text,                       -- e.g. antibiotic, vitamin, coccidiostat, electrolyte, liver tonic
  content text not null,               -- markdown: composition/description/indications/dosage/packing
  image_key text,                      -- storage key (R2) for the primary finished-product photo
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, slug)
);
alter table project_products enable row level security;

-- Extra files: literature PDFs + rendered literature pages, additional
-- product photos, reference images, logos, other documents. product_id is
-- null for project-level assets.
create table if not exists project_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  product_id uuid references project_products (id) on delete cascade,
  kind text not null,                  -- product_image | literature_pdf | literature_page | reference_image | logo | document | other
  title text not null,
  storage_key text not null,
  content_type text not null,
  notes text,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists project_assets_project_idx on project_assets (project_id, kind);
create index if not exists project_assets_product_idx on project_assets (product_id, sort);
alter table project_assets enable row level security;

-- Public CDN copies (GitHub repo served through cdn.jsdelivr.net) of knowledge-
-- base images. The claude.ai widget/artifact sandbox blocks every origin except
-- a few CDNs (cdnjs, esm.sh, jsdelivr, unpkg, Google Fonts), so files Claude web
-- must embed have to be published here first (kb_publish_to_cdn — explicit,
-- confirm-gated because the repo is PUBLIC). Keyed by storage key so it covers
-- primary product photos and project_assets alike. cdn_url pins the commit sha.
create table if not exists kb_cdn_files (
  storage_key text primary key,
  cdn_path text not null,
  cdn_url text not null,
  commit_sha text not null,
  published_at timestamptz not null default now()
);
alter table kb_cdn_files enable row level security;


-- ── Letters (letterhead drafts) ──────────────────────────────
-- Letters written on the A4 letterhead (/dashboard/letterhead): saved so
-- they can be reopened, reused (duplicated) and reprinted. body is the
-- editor's HTML, restricted client-side to a small whitelist (bold/italic/
-- underline, lists, alignment — lib/dashboard/letter-html.ts). ref_no comes
-- from next_document_number ('letter'), e.g. LTR-2026-001. title is only
-- for the list — it never prints.
create table if not exists letters (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ref_no text not null unique,
  title text not null default '',
  letter_date date not null default current_date,
  show_meta boolean not null default true,   -- print "Ref" + "Date" above the body
  body text not null default ''
);
create index if not exists letters_updated_idx on letters (updated_at desc);
alter table letters enable row level security;

-- ── Letters: optional date and own ref (2026-10-05) ──────────
-- A letter has no date and no printed ref until Shoaib types them; the sheet
-- prints "Date: ____" / "Ref: ____" lines to write on. print_ref is the ref
-- printed on the letter; ref_no stays the internal LTR record number.
-- Letters written before this keep their date and print their LTR number.
alter table letters alter column letter_date drop not null;
alter table letters alter column letter_date drop default;
alter table letters add column if not exists print_ref text not null default '';
update letters set print_ref = ref_no where print_ref = '' and created_at < '2026-10-06';

-- ── Password vault v2 (2026-09-26) ───────────────────────────
-- Entries are now filed client → project, and everything describing an
-- entry (title, platform, every field) lives inside the encrypted payload.
-- Only the client/project links stay plaintext, so the list can be grouped
-- and a deleted project just unfiles its entries. The old title/service
-- columns are kept (written as ''/null) so nothing breaks for old rows.
alter table vault_entries add column if not exists project_id uuid references client_projects (id) on delete set null;
alter table vault_entries alter column title set default '';
create index if not exists vault_entries_project_idx on vault_entries (project_id);

-- ── Client portal (2026-09-26) ───────────────────────────────
-- /portal: clients sign in to see their projects and send Shoaib their
-- account logins. A portal user is a Supabase auth user whose app_metadata
-- is { role: 'client', client_id } — written only by the dashboard invite
-- (service role), never by the user. This table lists who has access, for
-- the "Portal access" card on a client's page.
create table if not exists client_portal_users (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  client_id uuid not null references clients (id) on delete cascade,
  user_id uuid not null unique,          -- auth.users.id
  email text not null,
  last_invited_at timestamptz not null default now()
);
create index if not exists client_portal_users_client_idx on client_portal_users (client_id);
alter table client_portal_users enable row level security;

-- Vault keypair, so a client can encrypt logins TO the vault without being
-- able to read anything back: the public key is plaintext (RSA-OAEP, SPKI),
-- the private key is encrypted with the vault's data key in Shoaib's
-- browser — the server can never decrypt a submission.
alter table vault_meta add column if not exists public_key text;
alter table vault_meta add column if not exists wrapped_private_key text;
alter table vault_meta add column if not exists wrapped_private_key_iv text;

-- Logins a client sent from the portal. Hybrid encryption: a one-off AES
-- key encrypts the payload, and is itself RSA-encrypted to the vault public
-- key. `platforms` (plaintext ids like 'instagram') only drives the status
-- list the client sees. Once Shoaib imports a submission into the vault its
-- ciphertext is wiped and only the status remains.
create table if not exists vault_submissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  client_id uuid not null references clients (id) on delete cascade,
  project_id uuid references client_projects (id) on delete set null,
  submitted_by uuid,                     -- auth.users.id of the portal user
  platforms text[] not null default '{}',
  wrapped_key text not null default '',
  ciphertext text not null default '',
  iv text not null default '',
  status text not null default 'received' check (status in ('received', 'imported')),
  imported_at timestamptz
);
create index if not exists vault_submissions_client_idx on vault_submissions (client_id, created_at desc);
alter table vault_submissions enable row level security;

-- Accounts Shoaib has asked a client for — shown in the portal as
-- "requested" until the client sends that platform for that project.
create table if not exists vault_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  client_id uuid not null references clients (id) on delete cascade,
  project_id uuid references client_projects (id) on delete cascade,
  platform text not null,
  note text,
  fulfilled_at timestamptz
);
create index if not exists vault_requests_client_idx on vault_requests (client_id);
alter table vault_requests enable row level security;

-- One-page social media setup intake (2026-09-26): the form now asks for a
-- business overview, a USP and design references. The older multi-step
-- form's columns stay (and keep their data) — the dashboard still shows them.
alter table client_intakes add column if not exists business_overview text;
alter table client_intakes add column if not exists usp text;
alter table client_intakes add column if not exists design_references text;

-- Shoaib's own accounts that clients grant access TO (Google account, Ads
-- MCC ID, Meta Business portfolio ID…) — Settings → My access accounts.
-- Prefills vault access grants and writes the portal's "give me access"
-- steps. Not secret: it's exactly what a client types in to add him.
alter table settings add column if not exists access_identities jsonb not null default '{}'::jsonb;

-- ── Client portal roles (2026-09-26) ─────────────────────────
-- Access flows down: Shoaib switches features on per client (what its
-- Owner(s) get); an Owner with 'team' adds team members and gives each a
-- subset, optionally limited to some projects. Effective access is always
-- re-checked against the client's current features (lib/portal/features.ts).
alter table clients add column if not exists portal_features text[] not null default '{intakes,credentials,linkedin}';
alter table clients alter column portal_features set default '{intakes,credentials,linkedin}';
alter table client_portal_users add column if not exists role text not null default 'owner' check (role in ('owner', 'member'));
alter table client_portal_users add column if not exists permissions text[] not null default '{}';
alter table client_portal_users add column if not exists project_ids uuid[];      -- null = every project
alter table client_portal_users add column if not exists invited_by uuid;         -- the Owner who invited them; null = Shoaib

-- Client portal uploads (2026-09-26): clients/their team upload final,
-- approved graphics from /portal/planner; each becomes a normal
-- 'pending_caption' post on the chosen date. These record who sent it and
-- their note, shown on the dashboard Planner.
alter table scheduled_posts add column if not exists uploaded_by_email text;   -- null = uploaded by Shoaib
alter table scheduled_posts add column if not exists client_note text;

-- ── Proposal dates + retainer totals (2026-09-28) ────────────
-- The date printed on a proposal ("Prepared …") and an optional
-- valid-until, both editable. Null proposal_date = its created_at date.
alter table proposals add column if not exists proposal_date date;
alter table proposals add column if not exists valid_until date;
-- Tools & subscriptions are optional (the client takes them if and when
-- they choose), so a proposal's total is now its services only: the
-- monthly retainer plus any one-time fees. Re-bases existing proposals.
update proposals set total = subtotal - discount_amount + tax_amount;

-- Meta Ads connections (Facebook Login for Business on the "ABS Marketing"
-- app), one per client project. The token is AES-256-GCM encrypted with
-- SOCIAL_TOKENS_ENCRYPTION_KEY. Used by /dashboard/ads.
create table if not exists meta_ad_connections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references client_projects(id) on delete cascade,
  access_token_enc text not null,
  token_expires_at timestamptz,
  connected_user_id text,
  connected_user_name text,
  ad_accounts jsonb not null default '[]'::jsonb,
  pages jsonb not null default '[]'::jsonb,
  selected_ad_account_id text,
  connected_at timestamptz not null default now()
);
alter table meta_ad_connections enable row level security;

-- Google Business Profile connections, one per client project. The OAuth
-- client is the "Socially Snap" Google Cloud project's (API Vault service
-- "gmb"); the grant's refresh token is AES-256-GCM encrypted with
-- SOCIAL_TOKENS_ENCRYPTION_KEY. Used by /dashboard/gbp and the gbp_* MCP tools.
create table if not exists gbp_connections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references client_projects(id) on delete cascade,
  refresh_token_enc text not null,
  connected_email text,
  locations jsonb not null default '[]'::jsonb,
  selected_location text,
  connected_at timestamptz not null default now()
);
alter table gbp_connections enable row level security;
-- 2026-12-17: set when the client signed in with their own Google account in
-- the portal; null = connected by Shoaib. The portal shows the locations of
-- the first kind only, and the dashboard never reuses it for other projects.
alter table gbp_connections add column if not exists portal_client_id uuid references clients (id) on delete cascade;

-- Google-friendly pacing for Google Business Profile writes (replies,
-- posts, edits): every write is logged so lib/gbp.ts can refuse bulk
-- bursts — a minimum gap between any two writes and a daily cap per
-- location (Shoaib's standing rule, 2026-09-30).
create table if not exists gbp_write_log (
  id uuid primary key default gen_random_uuid(),
  location text not null,
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists gbp_write_log_created_idx on gbp_write_log (created_at desc);
create index if not exists gbp_write_log_loc_idx on gbp_write_log (location, created_at desc);
alter table gbp_write_log enable row level security;

-- Google Business review replies, written ahead (by Claude in a session or
-- via the gbp_queue_replies MCP tool) and sent one at a time by
-- /api/gbp/reply-cron at a human pace, through the same pacing rule.
-- status: approved (waiting to go) → sent, or skipped (already had a reply /
-- review gone), failed (3 errors), draft (held for Shoaib).
create table if not exists gbp_reply_queue (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects(id) on delete cascade,
  location text not null,
  review_id text not null,
  reviewer text,
  stars int,
  review_comment text,
  review_created_at timestamptz,
  reply text not null,
  status text not null default 'approved' check (status in ('draft', 'approved', 'sent', 'skipped', 'failed')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (location, review_id)
);
create index if not exists gbp_reply_queue_status_idx on gbp_reply_queue (status, review_created_at desc);
create index if not exists gbp_reply_queue_sent_idx on gbp_reply_queue (sent_at desc);
alter table gbp_reply_queue enable row level security;

-- The reply sender's clock. GitHub's */15 schedule actually fires only every
-- 4–5 hours (seen 2026-09-30), far too rarely for the queue, so Supabase's
-- own cron calls /api/gbp/reply-cron every 10 minutes; the endpoint decides
-- whether a person would send one now. The GitHub step stays as a backup —
-- two callers at once are safe (paceGbpWrite reserves the slot first).
-- The cron's token is generated right here and never leaves the database:
-- the endpoint reads it back with the service role (RLS on, no policies).
create table if not exists cron_tokens (
  name text primary key,
  token text not null,
  created_at timestamptz not null default now()
);
alter table cron_tokens enable row level security;
insert into cron_tokens (name, token)
  values ('gbp_reply', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
--
-- The schedule itself (pg_cron/pg_net aren't on every database, so run it
-- by hand once):
-- create extension if not exists pg_cron;
-- create extension if not exists pg_net;
-- select cron.schedule('gbp-reply-cron', '*/10 * * * *', $$
--   select net.http_get(
--     url := 'https://adsbyshoaib.com/api/gbp/reply-cron',
--     headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.cron_tokens where name = 'gbp_reply')),
--     timeout_milliseconds := 30000
--   );
-- $$);

-- The social poster, every minute, with its own token. The route does its
-- checks and reports only on a quarter hour. A job that already exists:
-- select cron.alter_job((select jobid from cron.job where jobname = 'social-cron'), schedule := '* * * * *');
insert into cron_tokens (name, token)
  values ('social', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
-- select cron.schedule('social-cron', '* * * * *', $$
--   select net.http_get(
--     url := 'https://adsbyshoaib.com/api/social/cron',
--     headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.cron_tokens where name = 'social')),
--     timeout_milliseconds := 60000
--   );
-- $$);

-- Planner posts published before the project's Google Business profile was
-- on the Planner, caught up on Google one at a time (lib/gbp-backfill.ts).
-- media_key = the image parked in storage for Google to fetch, when the
-- original upload was already cleared.
create table if not exists gbp_post_backfill (
  post_id uuid primary key references scheduled_posts(id) on delete cascade,
  project_id uuid not null references client_projects(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting', 'posted', 'failed', 'skipped')),
  attempts int not null default 0,
  last_error text,
  gbp_post text,
  media_key text,
  created_at timestamptz not null default now(),
  posted_at timestamptz
);
create index if not exists gbp_post_backfill_status_idx on gbp_post_backfill (status);
alter table gbp_post_backfill enable row level security;
-- To catch a project up (its already-posted planner posts):
-- insert into gbp_post_backfill (post_id, project_id)
--   select id, project_id from scheduled_posts where project_id = '<project id>' and status = 'posted'
--   on conflict (post_id) do nothing;

-- ── Planner: needs changes (2026-10-05) ──────────────────────
-- A planner upload with a mistake (wrong photo, unsuitable icon, wrong
-- number…) is held as 'needs_changes' instead of being scheduled.
-- review_note says what to fix; the uploader sees it on their portal
-- Planner and by email, replaces the image, and it goes back to
-- 'pending_caption'.
alter table scheduled_posts drop constraint if exists scheduled_posts_status_check;
alter table scheduled_posts add constraint scheduled_posts_status_check
  check (status in ('pending_caption', 'needs_changes', 'scheduled', 'posted', 'failed'));
alter table scheduled_posts add column if not exists review_note text;
alter table scheduled_posts add column if not exists review_flagged_at timestamptz;

-- ── Retainers: automatic monthly invoicing (2026-10-06) ─────────────
-- One retainer per accepted proposal: its monthly lines (services + monthly
-- tools) become an invoice on the 1st of every month, created as a DRAFT
-- for Shoaib to review and send. See docs/RETAINER-BILLING-PLAN.md.
create table if not exists retainers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  client_id uuid not null references clients (id) on delete cascade,
  proposal_id uuid unique references proposals (id) on delete set null,
  name text not null,
  status text not null default 'active' check (status in ('active','paused','ended')),
  currency text not null default 'PKR',
  -- Same maths as the proposal: discount + GST on services only; tools carry
  -- their own estimated international-transaction tax.
  discount_type text not null default 'percentage' check (discount_type in ('percentage','fixed')),
  discount_value numeric(12,2) not null default 0,
  tax_enabled boolean not null default false,
  tax_name text not null default 'GST',
  tax_rate numeric(5,2) not null default 0,
  tools_tax_enabled boolean not null default false,
  tools_tax_rate numeric(5,2) not null default 18,
  start_date date not null default current_date,
  -- The 1st of the next month to bill; advanced after each invoice.
  next_invoice_date date,
  end_date date,
  due_days int not null default 7,
  notes text
);
alter table retainers enable row level security;

create table if not exists retainer_items (
  id uuid primary key default gen_random_uuid(),
  retainer_id uuid not null references retainers (id) on delete cascade,
  catalog_item_id uuid references catalog_items (id) on delete set null,
  description text not null,
  quantity numeric(10,2) not null default 1,
  rate numeric(12,2) not null default 0,
  item_type text not null default 'service' check (item_type in ('service','tool')),
  sort_order int not null default 0
);
alter table retainer_items enable row level security;

-- An invoice generated from a retainer remembers which one and which month,
-- so the same month can never be billed twice.
alter table invoices add column if not exists retainer_id uuid references retainers (id) on delete set null;
alter table invoices add column if not exists period text; -- 'YYYY-MM'
create unique index if not exists invoices_retainer_period_uniq on invoices (retainer_id, period) where retainer_id is not null;

-- Optional lines (2026-10-06): a tool the client may or may not want billed. Unticked = kept on the retainer but left off invoices.
alter table retainer_items add column if not exists included boolean not null default true;

-- Retainer billing run (2026-10-06): daily at 06:00 PKT (01:00 UTC). On the
-- 1st it creates each active retainer's DRAFT invoice (app/api/billing/cron).
insert into cron_tokens (name, token)
  values ('billing', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
-- select cron.schedule('billing-cron', '0 1 * * *', $$
--   select net.http_get(
--     url := 'https://adsbyshoaib.com/api/billing/cron',
--     headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.cron_tokens where name = 'billing')),
--     timeout_milliseconds := 60000
--   );
-- $$);

-- ── Monthly client reports (billing phase 3, 2026-10-06) ─────────────
-- Where each project's numbers come from. GBP and social posts are found
-- automatically (gbp_connections / scheduled_posts); the ad accounts and
-- GA4 property are set per project on the report page:
-- { google_ads_customer_id, google_ads_login_customer_id,
--   meta_ad_account_id, meta_campaign_filter, ga4_property_id }
alter table client_projects add column if not exists report_sources jsonb not null default '{}'::jsonb;

-- One report per client per month: the KB work log (client-report-log-
-- YYYY-MM) of each of the client's projects + that month's numbers,
-- snapshotted into `sections` so a sent report never changes.
create table if not exists client_reports (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients (id) on delete cascade,
  period text not null,                -- 'YYYY-MM'
  status text not null default 'draft' check (status in ('draft', 'sent')),
  access_token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  summary text,
  sections jsonb not null default '[]'::jsonb,
  generated_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, period)
);
alter table client_reports enable row level security;

-- Public invoice link (billing phase 4, 2026-10-06): /invoice/[token].
-- Existing invoices get their own token from the volatile default.
alter table invoices add column if not exists access_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
create unique index if not exists invoices_access_token_uniq on invoices (access_token);

-- ── WhatsApp inbox (Socially Snap app, 2026-10-08) ──────────────────
-- docs/WHATSAPP-INBOX-PLAN.md. One row per connected WhatsApp number;
-- chats (contacts) and messages arrive through /api/whatsapp/webhook,
-- including messages staff send from the phone app (coexistence echoes).
create table if not exists wa_accounts (
  id uuid primary key default gen_random_uuid(),
  phone_number_id text not null unique,
  waba_id text,
  display_phone text,
  label text,
  project_id uuid references client_projects (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table wa_accounts enable row level security;

create table if not exists wa_contacts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references wa_accounts (id) on delete cascade,
  wa_id text not null,                 -- guest's WhatsApp number (digits)
  name text,
  ref_source text,                     -- FB / GA / GS / WEB (from "Ref:")
  ref_code text,                       -- e.g. SFC1
  status text not null default 'new' check (status in ('new', 'replied', 'booked', 'lost')),
  booking jsonb,                       -- { room, check_in, nights, amount }
  unread int not null default 0,
  last_message_at timestamptz,
  last_inbound_at timestamptz,         -- the free 24h reply window runs from here
  created_at timestamptz not null default now(),
  unique (account_id, wa_id)
);
create index if not exists wa_contacts_recent_idx on wa_contacts (account_id, last_message_at desc);
alter table wa_contacts enable row level security;

create table if not exists wa_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references wa_accounts (id) on delete cascade,
  contact_id uuid not null references wa_contacts (id) on delete cascade,
  wamid text unique,
  direction text not null check (direction in ('in', 'out')),
  via text,                            -- 'api' | 'app' (sent from the phone) | null for inbound
  type text not null default 'text',
  body text,
  status text,                         -- sent / delivered / read / failed (outbound)
  sent_at timestamptz not null default now(),
  raw jsonb
);
create index if not exists wa_messages_contact_idx on wa_messages (contact_id, sent_at);
alter table wa_messages enable row level security;

-- ── Hotel booking sources (2026-10-08) ─────────────────────────────
-- Where a client project's own website bookings live (each hotel site has
-- its own Supabase). The portal/dashboard READ them live — nothing is copied
-- here. The key is AES-256-GCM encrypted with API_VAULT_ENCRYPTION_KEY
-- (lib/api-vault-crypto.ts) and only ever used for SELECT queries.
create table if not exists project_booking_sources (
  project_id uuid primary key references client_projects (id) on delete cascade,
  kind text not null check (kind in ('silver_sand', 'elegant')),
  supabase_url text not null,
  key_enc text not null,
  updated_at timestamptz not null default now()
);
alter table project_booking_sources enable row level security;

-- Booking sources set by hand (2026-10-08): phone / walk-in bookings carry
-- no ad code, so staff pick one in the Bookings tab (dashboard or portal).
create table if not exists booking_source_overrides (
  project_id uuid not null references client_projects (id) on delete cascade,
  booking_ref text not null,
  source text not null,
  set_by text,
  updated_at timestamptz not null default now(),
  primary key (project_id, booking_ref)
);
alter table booking_source_overrides enable row level security;

-- ── Vault sharing with the client's portal Owner (2026-10-08) ────────
-- Zero-knowledge stays: each portal Owner makes a keypair in their browser;
-- the private key is wrapped with a PIN-derived key (PBKDF2) the server
-- never sees. When Shoaib's vault is unlocked, his browser seals every
-- shareable entry of that client to the Owner's public key (vault_shares).
-- The server only ever holds ciphertext. Members never get this.
alter table clients add column if not exists vault_share boolean not null default false;
alter table vault_entries add column if not exists portal_hidden boolean not null default false;

create table if not exists portal_vault_keys (
  user_id uuid primary key,                -- auth.users.id of the portal Owner
  client_id uuid not null references clients (id) on delete cascade,
  public_key text not null,                -- RSA-OAEP SPKI, base64
  wrapped_private_key text not null,       -- PKCS8, AES-GCM under PBKDF2(PIN)
  iv text not null,
  salt text not null,
  iterations int not null,
  created_at timestamptz not null default now()
);
alter table portal_vault_keys enable row level security;

create table if not exists vault_shares (
  entry_id uuid not null references vault_entries (id) on delete cascade,
  user_id uuid not null references portal_vault_keys (user_id) on delete cascade,
  client_id uuid not null references clients (id) on delete cascade,
  project_id uuid references client_projects (id) on delete set null,
  wrapped_key text not null,
  ciphertext text not null,
  iv text not null,
  entry_updated_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (entry_id, user_id)
);
create index if not exists vault_shares_user_idx on vault_shares (user_id);
alter table vault_shares enable row level security;

-- The hotel site, for hooks it exposes (Elegant: /api/portal/booking-completed).
alter table project_booking_sources add column if not exists site_url text;

-- ── WhatsApp automation (phase 4, 2026-10-08) ─────────────────────────
-- Per number: instant reply (if staff stay silent N minutes), after-hours
-- reply, one follow-up inside the free 24h window. All off until a message
-- is written and switched on. Runs every minute (pg_cron 'whatsapp-auto').
alter table wa_accounts add column if not exists automation jsonb not null default '{}'::jsonb;
alter table wa_contacts add column if not exists auto_reply_at timestamptz;
alter table wa_contacts add column if not exists follow_up_at timestamptz;

-- Ready-made answers staff drop into the reply box (rates, location, policy…).
create table if not exists wa_quick_replies (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references wa_accounts (id) on delete cascade,
  title text not null,
  body text not null,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
alter table wa_quick_replies enable row level security;

insert into cron_tokens (name, token)
  values ('wa_auto', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
-- select cron.schedule('whatsapp-auto', '* * * * *', $$ select net.http_get(url := 'https://adsbyshoaib.com/api/whatsapp/automation', headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.cron_tokens where name = 'wa_auto')), timeout_milliseconds := 55000); $$);

-- WhatsApp phase 5 (2026-10-09): when a chat's Meta Purchase went out (once per chat).
alter table wa_contacts add column if not exists conversion_sent_at timestamptz;
alter table wa_contacts add column if not exists conversion_result text;

-- Numbers connected via Embedded Signup (coexistence, 2026-10-09): each has its own
-- business token (AES-GCM, API_VAULT_ENCRYPTION_KEY) and the contacts/history sync request ids.
alter table wa_accounts add column if not exists access_token_enc text;
alter table wa_accounts add column if not exists onboarded_at timestamptz;
alter table wa_accounts add column if not exists sync_requests jsonb;

-- ── WhatsApp live chat, AiSensy-style (2026-10-09) ──────────────────
-- Active (automation handles it) / Requesting (guest waiting ≥15 min, or a
-- Ref-code booking request) / Intervened (staff took over — automation's
-- instant/after-hours replies pause until "Resolve"). Tags + notes live in
-- the Guest Profile panel. A guest who sends STOP is opted out: automation
-- never messages them again until they send START.
alter table wa_contacts add column if not exists intervened_at timestamptz;
alter table wa_contacts add column if not exists resolved_at timestamptz;
alter table wa_contacts add column if not exists tags text[] not null default '{}';
alter table wa_contacts add column if not exists notes text;
alter table wa_contacts add column if not exists opted_out_at timestamptz;
-- Existing chats: staff already answered the guest's latest message → Intervened.
update wa_contacts c set intervened_at = m.at
from (
  select contact_id, max(sent_at) as at from wa_messages
  where direction = 'out' and via in ('api', 'app') group by contact_id
) m
where m.contact_id = c.id and c.intervened_at is null
  and (c.last_inbound_at is null or m.at >= c.last_inbound_at);
-- ── WhatsApp broadcasts (2026-10-09) ──────────────────────────────────
-- One approved template to a filtered list of a number's contacts. Rows are
-- queued at creation and sent a batch per minute by the 'whatsapp-auto' cron
-- (keeps the number's quality rating safe); delivery/read come back on the
-- webhook by wamid. Opted-out (STOP) contacts are never queued.
create table if not exists wa_broadcasts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references wa_accounts (id) on delete cascade,
  name text not null,
  template jsonb not null,             -- snapshot: name, language, category, header, body, footer, vars
  params jsonb not null default '[]',  -- one value per {{n}}; "{name}" = the contact's first name
  audience jsonb not null default '{}',
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'done', 'cancelled')),
  scheduled_at timestamptz not null default now(),
  total int not null default 0,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists wa_broadcasts_account_idx on wa_broadcasts (account_id, created_at desc);
alter table wa_broadcasts enable row level security;

create table if not exists wa_broadcast_recipients (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references wa_broadcasts (id) on delete cascade,
  contact_id uuid not null references wa_contacts (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  wamid text,
  error text,
  sent_at timestamptz,
  unique (broadcast_id, contact_id)
);
create index if not exists wa_broadcast_recipients_queue_idx on wa_broadcast_recipients (broadcast_id) where status = 'queued';
create index if not exists wa_broadcast_recipients_wamid_idx on wa_broadcast_recipients (wamid);
alter table wa_broadcast_recipients enable row level security;
-- Per-broadcast counts for the Broadcasts page (one query instead of one per status).
create or replace function wa_broadcast_stats(ids uuid[])
returns table (broadcast_id uuid, queued int, sent int, delivered int, read int, failed int, skipped int, replied int)
language sql stable
set search_path = public
as $$
  select r.broadcast_id,
    count(*) filter (where r.status = 'queued')::int,
    count(*) filter (where r.status in ('sent', 'delivered', 'read'))::int,
    count(*) filter (where r.status in ('delivered', 'read'))::int,
    count(*) filter (where r.status = 'read')::int,
    count(*) filter (where r.status = 'failed')::int,
    count(*) filter (where r.status = 'skipped')::int,
    count(*) filter (where r.sent_at is not null and c.last_inbound_at > r.sent_at)::int
  from wa_broadcast_recipients r
  join wa_contacts c on c.id = r.contact_id
  where r.broadcast_id = any (ids)
  group by r.broadcast_id
$$;
revoke all on function wa_broadcast_stats(uuid[]) from public, anon, authenticated;

-- City per project (2026-10-09): the Planner shows that city's weather (Open-Meteo) on upcoming days.
alter table client_projects add column if not exists city text;

-- WhatsApp Overview page (2026-10-09): every number in one query, for the chosen accounts and period.
create or replace function wa_overview_stats(account_ids uuid[], since timestamptz)
returns jsonb
language sql stable
set search_path = public
as $$
with msgs as (
  select m.contact_id, m.direction, m.via, m.type, m.sent_at
  from wa_messages m
  where m.account_id = any (account_ids) and m.sent_at >= since
),
ordered as (
  select contact_id, direction, via, sent_at,
         lag(direction) over (partition by contact_id order by sent_at) as prev_dir
  from wa_messages
  where account_id = any (account_ids) and sent_at >= since - interval '1 day'
),
-- The first message of each customer "turn", and how long until a person answered it.
turns as (
  select o.contact_id, o.sent_at,
    (select min(r.sent_at) from wa_messages r
      where r.contact_id = o.contact_id and r.direction = 'out' and r.via in ('api', 'app')
        and r.sent_at > o.sent_at and r.sent_at < o.sent_at + interval '24 hours') as answered_at
  from ordered o
  where o.direction = 'in' and (o.prev_dir is distinct from 'in') and o.sent_at >= since
)
select jsonb_build_object(
  'conversations', (select count(distinct contact_id) from msgs where direction = 'in'),
  'new_contacts', (select count(*) from wa_contacts where account_id = any (account_ids) and created_at >= since),
  'received', (select count(*) from msgs where direction = 'in'),
  'sent_staff', (select count(*) from msgs where direction = 'out' and via in ('api', 'app') and type <> 'template'),
  'sent_auto', (select count(*) from msgs where direction = 'out' and via = 'auto'),
  'sent_template', (select count(*) from msgs where direction = 'out' and type = 'template' and via is distinct from 'broadcast'),
  'sent_broadcast', (select count(*) from msgs where direction = 'out' and via = 'broadcast'),
  'turns', (select count(*) from turns),
  'turns_answered', (select count(*) from turns where answered_at is not null),
  'median_reply_min', (select round((percentile_cont(0.5) within group (order by extract(epoch from answered_at - sent_at)) / 60)::numeric, 1)
                       from turns where answered_at is not null),
  'won', (select count(*) from wa_contacts where account_id = any (account_ids) and status = 'booked'
            and (booking ->> 'booked_at')::timestamptz >= since),
  'revenue', (select coalesce(sum(nullif(booking ->> 'amount', '')::numeric), 0) from wa_contacts
            where account_id = any (account_ids) and status = 'booked' and (booking ->> 'booked_at')::timestamptz >= since),
  'sources', (select coalesce(jsonb_object_agg(src, n), '{}'::jsonb) from (
      select coalesce(ref_source, 'none') as src, count(*) as n from wa_contacts
      where account_id = any (account_ids) and created_at >= since group by 1) s),
  'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'in', i, 'out', o) order by d), '[]'::jsonb) from (
      select (sent_at at time zone 'Asia/Karachi')::date as d,
             count(*) filter (where direction = 'in') as i,
             count(*) filter (where direction = 'out') as o
      from msgs group by 1) x),
  'broadcasts', (select jsonb_build_object(
      'count', count(distinct b.id),
      'sent', count(r.id) filter (where r.status in ('sent', 'delivered', 'read')),
      'delivered', count(r.id) filter (where r.status in ('delivered', 'read')),
      'read', count(r.id) filter (where r.status = 'read'),
      'failed', count(r.id) filter (where r.status = 'failed'))
    from wa_broadcasts b left join wa_broadcast_recipients r on r.broadcast_id = b.id
    where b.account_id = any (account_ids) and b.created_at >= since)
);
$$;
revoke all on function wa_overview_stats(uuid[], timestamptz) from public, anon, authenticated;

-- ── Payment accounts + client-uploaded payment receipts (2026-10-13) ──
-- Settings → Payment accounts: Pakistan + international bank details shown
-- on every invoice link and on /pay. Clients upload a transfer receipt there;
-- Shoaib confirms it by hand (Confirm records a payment on the invoice).
alter table settings add column if not exists payment_accounts jsonb not null default '{}'::jsonb;

create table if not exists payment_receipts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'invoice' check (source in ('invoice', 'pay_page')),
  invoice_id uuid references invoices (id) on delete cascade,
  invoice_number text,                    -- what the payer typed on /pay (a hint only)
  client_id uuid references clients (id) on delete set null,
  payer_name text,
  payer_email text,
  payer_phone text,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null,
  paid_on date,
  reference text,                         -- transaction / reference number
  note text,
  file_key text not null unique,          -- private object storage key (receipts/…)
  file_name text,
  file_type text,
  file_size integer,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected')),
  reject_reason text,
  payment_id uuid references payments (id) on delete set null,
  reviewed_at timestamptz
);

create index if not exists payment_receipts_status_idx on payment_receipts (status, created_at desc);
create index if not exists payment_receipts_invoice_idx on payment_receipts (invoice_id);
alter table payment_receipts enable row level security;

-- ── Finance: expenses, other income, monthly bills (2026-10-13) ──
-- Money in = invoice payments (payments) + "other income" rows here; money
-- out = expense rows here. Every amount is also kept in PKR (pkr_amount, at
-- the rate on the day) so reports add up in one currency. pass_through = a
-- client's own money (e.g. their ad budget) that isn't Shoaib's income or
-- cost — reports keep it out of profit.
create table if not exists finance_bills (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  vendor text,
  category text not null,
  amount numeric(12,2) not null check (amount >= 0),   -- usual amount (usage bills vary)
  currency text not null default 'PKR',
  frequency text not null default 'monthly' check (frequency in ('monthly', 'quarterly', 'yearly')),
  next_due date not null,
  client_id uuid references clients (id) on delete set null,
  method text,
  is_active boolean not null default true,
  notes text
);

create table if not exists finance_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  kind text not null check (kind in ('expense', 'income')),
  entry_date date not null default current_date,
  category text not null,
  party text,                             -- who was paid (expense) / who paid (income)
  description text,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'PKR',
  fx_rate numeric(12,4) not null default 1,   -- PKR for 1 unit of `currency`
  pkr_amount numeric(14,2) not null,
  client_id uuid references clients (id) on delete set null,
  pass_through boolean not null default false,
  method text,
  bill_id uuid references finance_bills (id) on delete set null,
  receipt_id uuid references payment_receipts (id) on delete set null,  -- a /pay receipt confirmed without an invoice
  file_key text unique,                   -- private object storage key (finance/…)
  file_name text,
  file_type text,
  file_size integer,
  notes text
);

create index if not exists finance_entries_date_idx on finance_entries (entry_date desc);
create index if not exists finance_entries_kind_idx on finance_entries (kind, entry_date desc);
create index if not exists finance_entries_client_idx on finance_entries (client_id);
create index if not exists finance_bills_due_idx on finance_bills (is_active, next_due);

-- Invoice payments in PKR too (an invoice in USD is received as PKR in the bank).
alter table payments add column if not exists fx_rate numeric(12,4);
alter table payments add column if not exists pkr_amount numeric(14,2);

alter table finance_bills enable row level security;
alter table finance_entries enable row level security;

-- Stories from a Google Drive folder (2026-10-16): one public ("anyone with
-- the link") folder per project; the social cron imports new images/videos
-- from it as Stories, up to per_day a day at the followers' active hours.
-- scheduled_posts.drive_file_id stops a file being imported twice.
create table if not exists story_drive_sources (
  project_id uuid primary key references client_projects(id) on delete cascade,
  folder_id text not null,
  folder_url text not null,
  per_day int not null default 8 check (per_day between 1 and 20),
  slot_hours int[],
  slots_updated_at timestamptz,
  last_synced_at timestamptz,
  last_result jsonb,
  created_at timestamptz not null default now()
);
alter table story_drive_sources enable row level security;
alter table scheduled_posts add column if not exists drive_file_id text;
-- Not unique: files are recycled (re-posted) once the whole folder has been used.
drop index if exists scheduled_posts_drive_file_idx;
create index if not exists scheduled_posts_drive_file_lookup on scheduled_posts (project_id, drive_file_id) where drive_file_id is not null;
-- Files held back from import (e.g. waiting for a brand/logo check).
alter table story_drive_sources add column if not exists hold_file_ids text[] not null default '{}';
-- Stories-stopped watchdog (2026-10-30, lib/story-watchdog.ts): the last alert
-- emailed for this folder's Stories, so it isn't sent every 15 minutes.
alter table story_drive_sources add column if not exists alert jsonb;
-- Portal upload report (2026-10-30, lib/upload-digest.ts): a client upload or
-- fix waiting for the uploader's session report; cleared once it's emailed.
alter table scheduled_posts add column if not exists client_activity jsonb;
-- Every published post / Reel / video is also shared as a Story (Shoaib,
-- 2026-10-16): the cron adds a story row pointing back at its post; the
-- unique index keeps it to one story per post.
alter table scheduled_posts add column if not exists story_of_post_id uuid references scheduled_posts(id) on delete set null;
create unique index if not exists scheduled_posts_story_of_idx on scheduled_posts (story_of_post_id) where story_of_post_id is not null;

-- Invoice discount, add-ons and complimentary retainer lines (Shoaib,
-- 2026-10-26). One invoice for the client, but its money is kept apart:
--  * the discount lives on the invoice (not as a negative line), so the
--    invoice shows the original prices, the discount and the total;
--  * add-ons (domain renewal, Claude subscription…) are their own lines —
--    each one chooses whether the discount and GST apply — and the add-on
--    share of every payment is client money in Finance, not income;
--  * a retainer keeps the proposal's complimentary services and its own
--    add-ons (every month, or only on the next invoice).
alter table invoices add column if not exists discount_type text not null default 'percentage' check (discount_type in ('percentage','fixed'));
alter table invoices add column if not exists discount_value numeric(12,2) not null default 0;
alter table invoices add column if not exists discount_amount numeric(12,2) not null default 0;
alter table invoices add column if not exists addons_total numeric(12,2) not null default 0;
alter table invoice_items add column if not exists line_kind text not null default 'service' check (line_kind in ('service','tool','addon'));
alter table invoice_items add column if not exists addon_discount boolean not null default false;
alter table invoice_items add column if not exists addon_tax boolean not null default false;
alter table retainer_items add column if not exists is_complimentary boolean not null default false;
create table if not exists retainer_addons (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  retainer_id uuid not null references retainers (id) on delete cascade,
  description text not null,
  quantity numeric(10,2) not null default 1,
  rate numeric(12,2) not null default 0,
  -- true = on every monthly invoice; false = only on the next one, then done.
  recurring boolean not null default false,
  apply_discount boolean not null default false,
  apply_tax boolean not null default false,
  -- A one-off add-on, once billed, remembers its invoice and isn't billed again.
  billed_invoice_id uuid references invoices (id) on delete set null,
  sort_order int not null default 0
);
alter table retainer_addons enable row level security;
create index if not exists retainer_addons_parent_idx on retainer_addons (retainer_id);

-- A post whose time was set by hand (Planner time picker, 2026-11-03). Drag keeps that time and
-- reorder leaves it alone; every older post stays false and behaves exactly as before.
alter table scheduled_posts add column if not exists time_manual boolean not null default false;

-- ── Row level security on tables that were left open (2026-11-08, Security Guard SG-020) ──
-- The public anon key ships to every browser; with RLS off, anyone could read these tables through
-- the REST API. With RLS on and no policies, only the service role (the app) can reach them.
alter table social_connections enable row level security;
alter table scheduled_posts enable row level security;
alter table mcp_oauth_clients enable row level security;
alter table mcp_oauth_codes enable row level security;
alter table mcp_oauth_refresh_tokens enable row level security;

-- ── MCP users (2026-11-09): people who may connect to the restricted user MCP (/api/mcp-user) ──
-- Shoaib is the admin and is not listed here. A user signs in with Google; the verified email must be
-- in this table and active. project_ids = the client projects the user may see; groups = tool groups.
create table if not exists mcp_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text,
  is_active boolean not null default true,
  project_ids uuid[] not null default '{}',
  groups text[] not null default '{kb_read}',
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
alter table mcp_users enable row level security;

-- codes and refresh tokens issued to a user carry that user (null = the admin, as before)
alter table mcp_oauth_codes add column if not exists user_id uuid references mcp_users (id) on delete cascade;
alter table mcp_oauth_refresh_tokens add column if not exists user_id uuid references mcp_users (id) on delete cascade;

-- "Publish now" (2026-11-09): the cron and the Planner button claim a due post before publishing,
-- so the same post can't go out twice. Empty except for the two minutes a publish takes.
alter table scheduled_posts add column if not exists claimed_until timestamptz;

-- Duplicates by content, not file name (2026-11-09): monthly folders reuse names (1.png, Friday-1.png…)
-- for new posts. media_md5 = the exact file, media_phash = a picture's look (near-copies), kept after
-- a posted file is deleted; source_drive_id = the Drive file a post came from (nothing left behind).
alter table scheduled_posts add column if not exists media_md5 text;
alter table scheduled_posts add column if not exists media_phash text;
alter table scheduled_posts add column if not exists media_seconds numeric;
alter table scheduled_posts add column if not exists source_drive_id text;
create index if not exists scheduled_posts_project_md5_idx on scheduled_posts (project_id, media_md5) where media_md5 is not null;
create index if not exists scheduled_posts_project_drive_idx on scheduled_posts (project_id, source_drive_id) where source_drive_id is not null;

-- Numbers connected in Socially Snap and only linked here (2026-11-16): no Meta token is held on this
-- site for them; sends, templates and broadcasts go through the Socially Snap API.
alter table wa_accounts add column if not exists via_socially_snap boolean not null default false;

-- Portal contact book (2026-11-16): one row per person per business, merged from the hotel website
-- (bookings, inquiries), WhatsApp chats and people added by hand. Kept up to date by lib/portal/contacts.ts
-- (when the page is opened, and every 30 minutes by the WhatsApp cron). Service role only, like the rest.
create table if not exists portal_contacts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  contact_key text not null,                         -- phone (92...), else "e:<email>", else "n:<name>"
  name text,
  phone text,
  email text,
  sources text[] not null default '{}',              -- website_booking, website_inquiry, whatsapp, manual
  notes text,
  bookings int not null default 0,
  inquiries int not null default 0,
  chats int not null default 0,
  total_spent numeric not null default 0,
  first_seen_at timestamptz not null default now(),
  last_activity_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, contact_key)
);
create index if not exists portal_contacts_recent_idx on portal_contacts (project_id, last_activity_at desc nulls last);
alter table portal_contacts enable row level security;

-- Marketing opt-in (2026-11-17): a guest can agree to offers by answering YES to the opt-in question
-- (lib/whatsapp/index.ts) or staff can record it (portal Contacts). Broadcasts from the portal go only to
-- these guests (wa_broadcasts.require_opt_in); STOP clears it. optin_asked_at: the question is asked once.
alter table wa_contacts add column if not exists marketing_opt_in_at timestamptz;
alter table wa_contacts add column if not exists marketing_opt_in_source text check (marketing_opt_in_source in ('chat_yes', 'staff'));
alter table wa_contacts add column if not exists optin_asked_at timestamptz;
alter table wa_contacts add column if not exists marketing_opt_in_by text;   -- who recorded it (portal user's e-mail), null for a YES in chat
alter table wa_broadcasts add column if not exists require_opt_in boolean not null default false;
alter table portal_contacts add column if not exists marketing_opt_in_at timestamptz;
alter table portal_contacts add column if not exists opted_out boolean not null default false;
create index if not exists wa_contacts_optin_idx on wa_contacts (account_id) where marketing_opt_in_at is not null;

-- ── WhatsApp booking bot (2026-11-17) ────────────────────────────────
-- Per-number settings and the state of each guest's booking conversation. Off until a number's settings are saved
-- with enabled = true (Dashboard → WhatsApp → Automation → Booking bot). Safe to run more than once.
alter table wa_accounts add column if not exists booking_bot jsonb;   -- { enabled, hotelName, bookingMode, alertEmail, advanceMode, advanceValue, holdMinutes, paymentText, refundNote, info }

create table if not exists wa_bot_sessions (
  contact_id uuid primary key references wa_contacts (id) on delete cascade,
  account_id uuid not null references wa_accounts (id) on delete cascade,
  step text not null,
  data jsonb not null default '{}',
  strikes int not null default 0,
  hold_until timestamptz,               -- the room is held until then, waiting for the receipt
  booking_ref text,                     -- the hotel's booking ref, once a booking was made
  last_wamid text,                      -- the last guest message handled (a webhook retry must not be answered twice)
  reminded_at timestamptz,
  confirmed_notified_at timestamptz,    -- the guest was told their booking is confirmed
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wa_bot_sessions_hold_idx on wa_bot_sessions (hold_until) where hold_until is not null;
create index if not exists wa_bot_sessions_ref_idx on wa_bot_sessions (booking_ref) where booking_ref is not null;
alter table wa_bot_sessions enable row level security;

-- ── Drive backup API keys (2026-11-28) ───────────────────────────────
-- Keys for /api/backup/v1: a client's cron job backs up into ONE Drive folder without ever
-- holding the Google token. Only the SHA-256 of a key is kept. Service role only (no policies).
create table if not exists drive_backup_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  key_hash text not null unique,
  key_hint text not null,
  folder_id text not null,
  max_file_bytes bigint not null default 5368709120,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
alter table drive_backup_keys enable row level security;
-- Own-drive keys (2026-11-28): the client's developer connects their own Google account (scope drive.file),
-- so backups use their storage. own_drive keys refuse to work until connected.
alter table drive_backup_keys add column if not exists own_drive boolean not null default false;
alter table drive_backup_keys add column if not exists google_refresh_token_enc text;   -- AES-256-GCM (lib/social-crypto.ts)
alter table drive_backup_keys add column if not exists google_email text;
alter table drive_backup_keys add column if not exists connected_at timestamptz;

-- ── WhatsApp watch keys (2026-11-30) ─────────────────────────────────
-- For scripts/wa-watch.mjs: a script on Shoaib's PC reads new inbound messages (GET /api/wa-watch/v1/new)
-- so a running Claude Code session hears about them. Read-only. Only the key's SHA-256 is kept.
create table if not exists wa_watch_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table wa_watch_keys enable row level security;

-- ── WhatsApp cron on/off switch (2026-12-03) ─────────────────────────
-- Shoaib: run 'whatsapp-auto' only during working hours, switched from the
-- dashboard (WhatsApp → Automation). Pausing the pg_cron job means Hostinger
-- gets no calls at all; inbound messages still arrive on the webhook.
create or replace function public.wa_auto_cron_status() returns boolean
language sql security definer set search_path = public, cron as $$
  select active from cron.job where jobname = 'whatsapp-auto' limit 1;
$$;
create or replace function public.wa_auto_cron_set(turn_on boolean) returns boolean
language plpgsql security definer set search_path = public, cron as $$
declare jid bigint;
begin
  select jobid into jid from cron.job where jobname = 'whatsapp-auto' limit 1;
  if jid is null then raise exception 'pg_cron job whatsapp-auto not found'; end if;
  perform cron.alter_job(jid, active := turn_on);
  return turn_on;
end $$;
revoke all on function public.wa_auto_cron_status() from public, anon, authenticated;
revoke all on function public.wa_auto_cron_set(boolean) from public, anon, authenticated;
grant execute on function public.wa_auto_cron_status() to service_role;
grant execute on function public.wa_auto_cron_set(boolean) to service_role;
-- Start with it OFF:
select public.wa_auto_cron_set(false);

-- ── Client collaboration on the user MCP (2026-12-03) ────────────────
-- Shoaib: a client (first: Ahmed Jahanzaib Shah, Tad Pharma + Meezab Z) works
-- with his own Claude on HIS projects only: writes KB docs (group kb_write),
-- and shares tasks, fact checks, approval/document requests and messages with
-- Shoaib (group collab). Every row belongs to one project; the user MCP only
-- ever touches the projects granted in mcp_users.project_ids.

-- Old version of a doc before a client changed it (undo / audit).
create table if not exists kb_doc_history (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  doc_type text not null,
  slug text not null,
  title text,
  content text,                        -- null = the doc did not exist before
  changed_by text not null,            -- email
  changed_at timestamptz not null default now()
);
create index if not exists kb_doc_history_doc_idx on kb_doc_history (project_id, doc_type, slug, changed_at desc);
alter table kb_doc_history enable row level security;

create table if not exists collab_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  title text not null,
  details text,
  status text not null default 'todo' check (status in ('todo', 'doing', 'blocked', 'done', 'dropped')),
  owner text not null default 'shoaib' check (owner in ('shoaib', 'client', 'both')),
  due_date date,
  progress_note text,
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists collab_tasks_project_idx on collab_tasks (project_id, status);
alter table collab_tasks enable row level security;

-- Source of facts: a claim from the KB marked verified / wrong / unsure, with proof.
create table if not exists collab_fact_checks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  doc_type text,
  slug text,
  claim text not null,
  verdict text not null check (verdict in ('verified', 'wrong', 'unsure')),
  correct_value text,
  evidence text,
  source_url text,
  checked_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists collab_fact_checks_project_idx on collab_fact_checks (project_id, created_at desc);
alter table collab_fact_checks enable row level security;

-- Shoaib asks: approve something, or send a document. The client answers.
create table if not exists collab_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  kind text not null check (kind in ('approval', 'document')),
  title text not null,
  details text,
  link text,
  status text not null default 'open' check (status in ('open', 'approved', 'changes', 'rejected', 'sent', 'cancelled')),
  response text,
  asset_ids uuid[] not null default '{}',
  created_by text not null,
  responded_by text,
  created_at timestamptz not null default now(),
  responded_at timestamptz
);
create index if not exists collab_requests_project_idx on collab_requests (project_id, status);
alter table collab_requests enable row level security;

create table if not exists collab_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references client_projects (id) on delete cascade,
  sender text not null check (sender in ('shoaib', 'client')),
  sender_email text not null,
  body text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz                  -- when the OTHER side read it
);
create index if not exists collab_messages_project_idx on collab_messages (project_id, created_at desc);
alter table collab_messages enable row level security;

-- Client portal: each client's own LinkedIn login (2026-12-05). A client
-- connects the LinkedIn member that administers their Company Pages; its
-- token is copied onto the Pages they import into their own projects, the
-- same way social_connections row 1 does for Shoaib's login. Never touches
-- other clients' rows.
create table if not exists portal_linkedin_logins (
  client_id uuid primary key references clients (id) on delete cascade,
  token_encrypted text not null,
  token_expires_at timestamptz,
  connected_at timestamptz not null default now()
);
alter table portal_linkedin_logins enable row level security;

-- Pinterest (2026-12-10): picture Pins from the Planner, one login per
-- project, with the board its Pins go to and the link they carry.
alter table client_social_accounts drop constraint if exists client_social_accounts_platform_check;
alter table client_social_accounts add constraint client_social_accounts_platform_check
  check (platform in ('facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'pinterest'));
alter table client_social_accounts add column if not exists pinterest_board_id text;
alter table client_social_accounts add column if not exists pinterest_board_name text;
alter table client_social_accounts add column if not exists pinterest_link text;

-- Client portal: each client's own Facebook login (2026-12-21), the same idea
-- as portal_linkedin_logins. Each Page they add gets its own Page token in
-- client_social_accounts. Kept apart from social_connections (Shoaib's logins).
create table if not exists portal_facebook_logins (
  client_id uuid primary key references clients (id) on delete cascade,
  fb_user_id text not null,
  fb_name text not null,
  token_encrypted text not null,
  token_expires_at timestamptz,
  connected_at timestamptz not null default now()
);
alter table portal_facebook_logins enable row level security;

-- Cash-on-delivery confirmation on WhatsApp (2026-12-28, docs/COD-CONFIRMATION.md).
-- One row per Shopify order that got a message; the unique order_id stops a second one.
create table if not exists wa_cod_orders (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  order_name text not null,
  customer text not null,
  total text not null,
  phone text,
  contact_id uuid references wa_contacts (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'cancel_requested', 'no_answer', 'failed', 'closed')),
  wamid text unique,
  reminder_wamid text unique,
  sent_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wa_cod_orders_pending_idx on wa_cod_orders (created_at) where status = 'pending';
alter table wa_cod_orders enable row level security;
insert into cron_tokens (name, token)
  values ('cod_confirm', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
-- select cron.schedule('cod-confirm', '*/15 * * * *', $$ select net.http_get(url := 'https://adsbyshoaib.com/api/shopify/cod-orders/sweep', headers := jsonb_build_object('Authorization', 'Bearer ' || (select token from public.cron_tokens where name = 'cod_confirm')), timeout_milliseconds := 55000); $$);

-- Offers after a confirmed COD order (docs/COD-CONFIRMATION.md, "Offers"). Sent by the cod-confirm cron job above.
create table if not exists wa_cod_offers (
  id uuid primary key default gen_random_uuid(),
  cod_order uuid not null references wa_cod_orders (id) on delete cascade,
  contact_id uuid not null references wa_contacts (id) on delete cascade,
  kind text not null check (kind in ('add_on', 'parcel', 'second')),
  status text not null default 'waiting' check (status in ('waiting', 'scheduled', 'sent', 'accepted', 'declined', 'skipped', 'failed')),
  since timestamptz,
  due_at timestamptz,
  wamid text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cod_order, kind)
);
create index if not exists wa_cod_offers_due_idx on wa_cod_offers (due_at) where status = 'scheduled';
alter table wa_cod_offers enable row level security;
alter table wa_contacts add column if not exists offers_stopped_at timestamptz; -- "Stop offers": order messages still go out
