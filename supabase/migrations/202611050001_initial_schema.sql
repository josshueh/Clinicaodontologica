-- OdontoCloud MVP schema
-- Run this entire migration in Supabase SQL Editor or with Supabase CLI.
-- Every patient-facing table is tenant-scoped by clinic_id and protected by RLS.

create extension if not exists pgcrypto;
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  license_number text,
  specialty text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  owner_id uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.clinic_members (
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'dentist' check (role in ('owner','admin','dentist','assistant')),
  created_at timestamptz not null default now(),
  primary key (clinic_id, user_id)
);

create table if not exists public.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  first_name text not null,
  last_name text not null,
  document_type text,
  document_number text,
  birth_date date,
  sex text,
  phone text,
  email text,
  address text,
  emergency_contact text,
  emergency_phone text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, clinic_id)
);

create table if not exists public.clinical_histories (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null,
  created_by uuid not null references auth.users(id),
  record_date date not null default current_date,
  history_type text not null default 'adult' check (history_type in ('adult', 'child')),
  reason text not null,
  present_illness text,
  medical_history text,
  allergies text,
  current_medications text,
  vital_signs text,
  exam text,
  diagnosis text,
  treatment_plan text,
  evolution text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinical_histories_patient_clinic_fk
    foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  unique (id, clinic_id)
);

create table if not exists public.prescriptions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null,
  doctor_id uuid not null references auth.users(id),
  prescription_date date not null default current_date,
  diagnosis text,
  general_instructions text,
  professional_name text,
  license_number text,
  created_at timestamptz not null default now(),
  unique (id, clinic_id),
  constraint prescriptions_patient_clinic_fk
    foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade
);

create table if not exists public.prescription_items (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  prescription_id uuid not null,
  medication text not null,
  strength text,
  presentation text,
  route text,
  dose text,
  frequency text,
  duration text,
  quantity text,
  instructions text,
  created_at timestamptz not null default now(),
  constraint prescription_items_rx_clinic_fk
    foreign key (prescription_id, clinic_id) references public.prescriptions(id, clinic_id) on delete cascade
);

create table if not exists public.odontogram_entries (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null,
  history_id uuid,
  created_by uuid not null references auth.users(id),
  tooth_code text not null check (tooth_code ~ '^(1[1-8]|2[1-8]|3[1-8]|4[1-8]|5[1-5]|6[1-5]|7[1-5]|8[1-5])$'),
  surface text,
  finding text not null,
  notes text,
  created_at timestamptz not null default now(),
  constraint odontogram_patient_clinic_fk
    foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  constraint odontogram_history_clinic_fk
    foreign key (history_id, clinic_id) references public.clinical_histories(id, clinic_id) on delete cascade
);

create index if not exists patients_clinic_created_idx on public.patients(clinic_id, created_at desc);
create index if not exists histories_clinic_date_idx on public.clinical_histories(clinic_id, record_date desc);
create index if not exists histories_patient_idx on public.clinical_histories(patient_id, record_date desc);
create index if not exists prescriptions_clinic_date_idx on public.prescriptions(clinic_id, prescription_date desc);
create index if not exists prescriptions_patient_idx on public.prescriptions(patient_id);
create index if not exists prescription_items_rx_idx on public.prescription_items(prescription_id);
create index if not exists odontogram_patient_tooth_idx on public.odontogram_entries(patient_id, tooth_code);

-- Updated timestamps
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
for each row execute function private.set_updated_at();
drop trigger if exists patients_set_updated_at on public.patients;
create trigger patients_set_updated_at before update on public.patients
for each row execute function private.set_updated_at();
drop trigger if exists histories_set_updated_at on public.clinical_histories;
create trigger histories_set_updated_at before update on public.clinical_histories
for each row execute function private.set_updated_at();

-- Profile row is created automatically at signup.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, nullif(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function private.handle_new_user();

-- Small security-definer helpers avoid recursive membership policies.
create or replace function private.is_clinic_member(_clinic_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.clinic_members cm
    where cm.clinic_id = _clinic_id and cm.user_id = (select auth.uid())
  );
$$;

create or replace function private.has_clinic_role(_clinic_id uuid, _roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.clinic_members cm
    where cm.clinic_id = _clinic_id
      and cm.user_id = (select auth.uid())
      and cm.role = any(_roles)
  );
$$;

create or replace function private.can_view_profile(_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select _profile_id = (select auth.uid()) or exists (
    select 1
    from public.clinic_members mine
    join public.clinic_members theirs on theirs.clinic_id = mine.clinic_id
    where mine.user_id = (select auth.uid())
      and theirs.user_id = _profile_id
  );
$$;

grant execute on function private.is_clinic_member(uuid) to authenticated;
grant execute on function private.has_clinic_role(uuid, text[]) to authenticated;
grant execute on function private.can_view_profile(uuid) to authenticated;

-- RLS on every exposed table.
alter table public.profiles enable row level security;
alter table public.clinics enable row level security;
alter table public.clinic_members enable row level security;
alter table public.patients enable row level security;
alter table public.clinical_histories enable row level security;
alter table public.prescriptions enable row level security;
alter table public.prescription_items enable row level security;
alter table public.odontogram_entries enable row level security;

-- Explicit client grants. RLS remains the data boundary.
revoke all on public.profiles, public.clinics, public.clinic_members, public.patients,
  public.clinical_histories, public.prescriptions, public.prescription_items,
  public.odontogram_entries from anon, authenticated;

grant select, insert, update on public.profiles to authenticated;
grant select, insert, update on public.clinics to authenticated;
grant select, insert, update, delete on public.clinic_members to authenticated;
grant select, insert, update, delete on public.patients to authenticated;
grant select, insert, update, delete on public.clinical_histories to authenticated;
grant select, insert, update, delete on public.prescriptions to authenticated;
grant select, insert, update, delete on public.prescription_items to authenticated;
grant select, insert, update, delete on public.odontogram_entries to authenticated;

-- Profiles: own record, plus names of colleagues in the same clinic.
create policy profiles_select_shared on public.profiles for select to authenticated
using (private.can_view_profile(id));
create policy profiles_insert_self on public.profiles for insert to authenticated
with check (id = (select auth.uid()));
create policy profiles_update_self on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

-- Clinics and memberships.
create policy clinics_select_member on public.clinics for select to authenticated
using (owner_id = (select auth.uid()) or private.is_clinic_member(id));
create policy clinics_insert_owner on public.clinics for insert to authenticated
with check (owner_id = (select auth.uid()));
create policy clinics_update_admin on public.clinics for update to authenticated
using (private.has_clinic_role(id, array['owner','admin']))
with check (private.has_clinic_role(id, array['owner','admin']));

create policy clinic_members_select_team on public.clinic_members for select to authenticated
using (private.is_clinic_member(clinic_id) or user_id = (select auth.uid()));
create policy clinic_members_insert_owner_self on public.clinic_members for insert to authenticated
with check (
  user_id = (select auth.uid()) and exists (
    select 1 from public.clinics c
    where c.id = clinic_id and c.owner_id = (select auth.uid())
  )
);
create policy clinic_members_update_admin on public.clinic_members for update to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']))
with check (private.has_clinic_role(clinic_id, array['owner','admin']));
create policy clinic_members_delete_admin on public.clinic_members for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

-- Patient and clinical records are readable/writable by members of that clinic.
create policy patients_select_member on public.patients for select to authenticated
using (private.is_clinic_member(clinic_id));
create policy patients_insert_member on public.patients for insert to authenticated
with check (private.is_clinic_member(clinic_id) and created_by = (select auth.uid()));
create policy patients_update_member on public.patients for update to authenticated
using (private.is_clinic_member(clinic_id))
with check (private.is_clinic_member(clinic_id));
create policy patients_delete_admin on public.patients for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

create policy histories_select_member on public.clinical_histories for select to authenticated
using (private.is_clinic_member(clinic_id));
create policy histories_insert_member on public.clinical_histories for insert to authenticated
with check (private.is_clinic_member(clinic_id) and created_by = (select auth.uid()));
create policy histories_update_member on public.clinical_histories for update to authenticated
using (private.is_clinic_member(clinic_id))
with check (private.is_clinic_member(clinic_id));
create policy histories_delete_admin on public.clinical_histories for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

create policy prescriptions_select_member on public.prescriptions for select to authenticated
using (private.is_clinic_member(clinic_id));
create policy prescriptions_insert_member on public.prescriptions for insert to authenticated
with check (private.is_clinic_member(clinic_id) and doctor_id = (select auth.uid()));
create policy prescriptions_update_member on public.prescriptions for update to authenticated
using (private.is_clinic_member(clinic_id))
with check (private.is_clinic_member(clinic_id));
create policy prescriptions_delete_admin on public.prescriptions for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

create policy prescription_items_select_member on public.prescription_items for select to authenticated
using (private.is_clinic_member(clinic_id));
create policy prescription_items_insert_member on public.prescription_items for insert to authenticated
with check (private.is_clinic_member(clinic_id));
create policy prescription_items_update_member on public.prescription_items for update to authenticated
using (private.is_clinic_member(clinic_id))
with check (private.is_clinic_member(clinic_id));
create policy prescription_items_delete_admin on public.prescription_items for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

create policy odontogram_select_member on public.odontogram_entries for select to authenticated
using (private.is_clinic_member(clinic_id));
create policy odontogram_insert_member on public.odontogram_entries for insert to authenticated
with check (private.is_clinic_member(clinic_id) and created_by = (select auth.uid()));
create policy odontogram_update_member on public.odontogram_entries for update to authenticated
using (private.is_clinic_member(clinic_id))
with check (private.is_clinic_member(clinic_id));
create policy odontogram_delete_admin on public.odontogram_entries for delete to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

-- Restrict the private helper schema itself. Its functions are only invoked by policies.
revoke all on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on function private.is_clinic_member(uuid) to authenticated;
grant execute on function private.has_clinic_role(uuid, text[]) to authenticated;
grant execute on function private.can_view_profile(uuid) to authenticated;
