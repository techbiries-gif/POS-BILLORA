-- Seed data for pos-base cloud: platform admin, demo business, store, tills, PLUs, and staff.
-- This seed is re-runnable on a fresh database only (no idempotence).

begin;

-- Fixed UUIDs for deterministic auth
do $$
declare
  admin_id uuid := '00000000-0000-4000-8000-00000000a001'::uuid;
  owner_id uuid := '00000000-0000-4000-8000-00000000a002'::uuid;
begin
  -- Auth users (compatible with both real GoTrue and local stub)
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    admin_id,
    '00000000-0000-0000-0000-000000000000'::uuid,
    'authenticated',
    'authenticated',
    'admin@pos-base.local',
    extensions.crypt('demo-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  ), (
    owner_id,
    '00000000-0000-0000-0000-000000000000'::uuid,
    'authenticated',
    'authenticated',
    'owner@demo.local',
    extensions.crypt('demo-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(),
    now()
  );

  -- Auth identities for real Supabase (skipped on stub if table doesn't exist)
  if to_regclass('auth.identities') is not null then
    execute format(
      'insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at) values ' ||
      '(%L, %L, %L, %L, %L, now(), now(), now()),' ||
      '(%L, %L, %L, %L, %L, now(), now(), now())',
      admin_id, admin_id, admin_id::text, 'email',
      jsonb_build_object('sub', admin_id, 'email', 'admin@pos-base.local', 'email_verified', true),
      owner_id, owner_id, owner_id::text, 'email',
      jsonb_build_object('sub', owner_id, 'email', 'owner@demo.local', 'email_verified', true)
    );
  end if;

  -- Platform admin entry
  insert into public.platform_admins (user_id, added_at)
  values (admin_id, now());

  -- Platform settings (single row)
  insert into public.platform_settings (
    id, supplier_name, supplier_address, supplier_tin,
    accreditation_no, accreditation_issued_on, updated_at
  ) values (
    true,
    'pos-base Software Inc. (DEMO)',
    '10 Software St, Makati City',
    '000987654',
    'DEMO-ACC-0001',
    '2026-12-01'::date,
    now()
  );

  -- Create business as the platform admin using create_business RPC
  -- We need to set JWT claims for the RPC to work
  set local role authenticated;
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', admin_id::text, 'role', 'authenticated')::text,
    true);

  -- Call create_business and capture the business ID using a temp table
  -- (psql \gset is not available under supabase db reset)
  create temporary table _biz_id (id uuid);
  insert into _biz_id
  select public.create_business(jsonb_build_object(
    'registeredName', 'Kusina Demo Inc.',
    'tradeName', null,
    'tin', '000123456',
    'headOfficeBranchCode', '00001',
    'registeredAddress', '123 Demo St, Makati City',
    'vatRegistered', true
  ));

  -- Reset role back to authenticated for subsequent operations
  reset role;

  -- Get the business ID for use in subsequent inserts
  declare
    v_business_id uuid;
    v_store_id uuid;
    v_printer_id uuid;
    v_till1_id uuid;
    v_till2_id uuid;
    v_dept_mains uuid;
    v_dept_rice uuid;
    v_dept_sides uuid;
    v_dept_drinks uuid;
    v_staff_1001 uuid;
    v_staff_2001 uuid;
    v_staff_3001 uuid;
  begin
    select id into v_business_id from _biz_id;

    -- Owner membership
    insert into public.memberships (business_id, user_id, role)
    values (v_business_id, owner_id, 'owner');

    -- Store
    insert into public.stores (business_id, name, address, branch_code, business_day_cutoff, active)
    values (v_business_id, 'Makati', 'Makati City', '00001', '05:00'::time, true)
    returning id into v_store_id;

    -- Printer
    insert into public.printers (business_id, store_id, name, host, port, width, active)
    values (v_business_id, v_store_id, 'Receipt Printer', '192.168.1.50', 9100, 48, true)
    returning id into v_printer_id;

    -- Tills
    insert into public.tills (
      business_id, store_id, name, min, machine_serial_no, ptu_no,
      ptu_issued_on, invoice_serial_width, receipt_printer_id, active
    ) values (
      v_business_id, v_store_id, 'Till 1', 'DEMO-MIN-0001', 'SN-0001', 'PTU-0001',
      '2026-12-01'::date, 10, v_printer_id, true
    ), (
      v_business_id, v_store_id, 'Till 2', 'DEMO-MIN-0002', 'SN-0002', 'PTU-0002',
      '2026-12-01'::date, 10, v_printer_id, true
    );

    -- Update Dine In service charge to 10% (1000 basis points)
    update public.sales_categories
    set service_charge_bp = 1000
    where business_id = v_business_id and name = 'Dine In';

    -- Create 4 departments
    insert into public.departments (business_id, code, name)
    values (v_business_id, 'MAINS', 'Main Courses')
    returning id into v_dept_mains;

    insert into public.departments (business_id, code, name)
    values (v_business_id, 'RICE-NOODLES', 'Rice & Noodles')
    returning id into v_dept_rice;

    insert into public.departments (business_id, code, name)
    values (v_business_id, 'SIDES', 'Sides')
    returning id into v_dept_sides;

    insert into public.departments (business_id, code, name)
    values (v_business_id, 'DRINKS-DESSERTS', 'Drinks & Desserts')
    returning id into v_dept_drinks;

    -- Insert 20 PLUs (20 Filipino dishes)
    -- MAINS (7 items): prices level 1, level 2 (~4% lower as per demo convention)
    insert into public.plus (business_id, code, name, department_id, tax_class, sc_pwd_eligible, active)
    values
      (v_business_id, 'ADOBO', 'Chicken Adobo', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'SINIGANG', 'Pork Sinigang', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'KAREKARE', 'Kare-Kare', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'LECHON', 'Lechon Kawali', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'SISIG', 'Sisig', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'BULALO', 'Bulalo', v_dept_mains, 'vatable', true, true),
      (v_business_id, 'TINOLA', 'Tinola', v_dept_mains, 'vatable', true, true),
      -- RICE-NOODLES (5 items)
      (v_business_id, 'CANTON', 'Pancit Canton', v_dept_rice, 'vatable', true, true),
      (v_business_id, 'BIHON', 'Pancit Bihon', v_dept_rice, 'vatable', true, true),
      (v_business_id, 'GARLICRICE', 'Garlic Rice', v_dept_rice, 'vatable', true, true),
      (v_business_id, 'PLAINRICE', 'Plain Rice', v_dept_rice, 'vatable', true, true),
      (v_business_id, 'LUMPIA', 'Lumpiang Shanghai', v_dept_rice, 'vatable', true, true),
      -- SIDES (2 items)
      (v_business_id, 'BISTEK', 'Bistek Tagalog', v_dept_sides, 'vatable', true, true),
      (v_business_id, 'LAING', 'Laing', v_dept_sides, 'vatable', true, true),
      -- DRINKS-DESSERTS (6 items)
      (v_business_id, 'HALOHALO', 'Halo-Halo', v_dept_drinks, 'vatable', true, true),
      (v_business_id, 'LECHEPLAN', 'Leche Flan', v_dept_drinks, 'vatable', true, true),
      (v_business_id, 'BUKOJUICE', 'Buko Juice', v_dept_drinks, 'vatable', true, true),
      (v_business_id, 'CALAMANSIJUICE', 'Calamansi Juice', v_dept_drinks, 'vatable', true, true),
      (v_business_id, 'SMP', 'San Miguel Pale Pilsen', v_dept_drinks, 'vatable', false, true),
      (v_business_id, 'ICEDTEA', 'Iced Tea', v_dept_drinks, 'vatable', true, true);

    -- Insert PLU prices (level 1 = Dine In, level 2 = Take Out at ~4% lower)
    -- Prices in centavos. Using sample prices for Filipino food: 150-300 PHP range
    insert into public.plu_prices (plu_id, business_id, level, price)
    select id, v_business_id, 1, 20000 from public.plus where business_id = v_business_id and code = 'ADOBO'
    union all select id, v_business_id, 2, 19200 from public.plus where business_id = v_business_id and code = 'ADOBO'
    union all select id, v_business_id, 1, 22000 from public.plus where business_id = v_business_id and code = 'SINIGANG'
    union all select id, v_business_id, 2, 21120 from public.plus where business_id = v_business_id and code = 'SINIGANG'
    union all select id, v_business_id, 1, 25000 from public.plus where business_id = v_business_id and code = 'KAREKARE'
    union all select id, v_business_id, 2, 24000 from public.plus where business_id = v_business_id and code = 'KAREKARE'
    union all select id, v_business_id, 1, 28000 from public.plus where business_id = v_business_id and code = 'LECHON'
    union all select id, v_business_id, 2, 26880 from public.plus where business_id = v_business_id and code = 'LECHON'
    union all select id, v_business_id, 1, 18000 from public.plus where business_id = v_business_id and code = 'SISIG'
    union all select id, v_business_id, 2, 17280 from public.plus where business_id = v_business_id and code = 'SISIG'
    union all select id, v_business_id, 1, 24000 from public.plus where business_id = v_business_id and code = 'BULALO'
    union all select id, v_business_id, 2, 23040 from public.plus where business_id = v_business_id and code = 'BULALO'
    union all select id, v_business_id, 1, 20000 from public.plus where business_id = v_business_id and code = 'TINOLA'
    union all select id, v_business_id, 2, 19200 from public.plus where business_id = v_business_id and code = 'TINOLA'
    union all select id, v_business_id, 1, 15000 from public.plus where business_id = v_business_id and code = 'CANTON'
    union all select id, v_business_id, 2, 14400 from public.plus where business_id = v_business_id and code = 'CANTON'
    union all select id, v_business_id, 1, 15000 from public.plus where business_id = v_business_id and code = 'BIHON'
    union all select id, v_business_id, 2, 14400 from public.plus where business_id = v_business_id and code = 'BIHON'
    union all select id, v_business_id, 1, 8000 from public.plus where business_id = v_business_id and code = 'GARLICRICE'
    union all select id, v_business_id, 2, 7680 from public.plus where business_id = v_business_id and code = 'GARLICRICE'
    union all select id, v_business_id, 1, 6000 from public.plus where business_id = v_business_id and code = 'PLAINRICE'
    union all select id, v_business_id, 2, 5760 from public.plus where business_id = v_business_id and code = 'PLAINRICE'
    union all select id, v_business_id, 1, 12000 from public.plus where business_id = v_business_id and code = 'LUMPIA'
    union all select id, v_business_id, 2, 11520 from public.plus where business_id = v_business_id and code = 'LUMPIA'
    union all select id, v_business_id, 1, 20000 from public.plus where business_id = v_business_id and code = 'BISTEK'
    union all select id, v_business_id, 2, 19200 from public.plus where business_id = v_business_id and code = 'BISTEK'
    union all select id, v_business_id, 1, 18000 from public.plus where business_id = v_business_id and code = 'LAING'
    union all select id, v_business_id, 2, 17280 from public.plus where business_id = v_business_id and code = 'LAING'
    union all select id, v_business_id, 1, 16000 from public.plus where business_id = v_business_id and code = 'HALOHALO'
    union all select id, v_business_id, 2, 15360 from public.plus where business_id = v_business_id and code = 'HALOHALO'
    union all select id, v_business_id, 1, 14000 from public.plus where business_id = v_business_id and code = 'LECHEPLAN'
    union all select id, v_business_id, 2, 13440 from public.plus where business_id = v_business_id and code = 'LECHEPLAN'
    union all select id, v_business_id, 1, 10000 from public.plus where business_id = v_business_id and code = 'BUKOJUICE'
    union all select id, v_business_id, 2, 9600 from public.plus where business_id = v_business_id and code = 'BUKOJUICE'
    union all select id, v_business_id, 1, 8000 from public.plus where business_id = v_business_id and code = 'CALAMANSIJUICE'
    union all select id, v_business_id, 2, 7680 from public.plus where business_id = v_business_id and code = 'CALAMANSIJUICE'
    union all select id, v_business_id, 1, 15000 from public.plus where business_id = v_business_id and code = 'SMP'
    union all select id, v_business_id, 2, 14400 from public.plus where business_id = v_business_id and code = 'SMP'
    union all select id, v_business_id, 1, 7000 from public.plus where business_id = v_business_id and code = 'ICEDTEA'
    union all select id, v_business_id, 2, 6720 from public.plus where business_id = v_business_id and code = 'ICEDTEA';

    -- Insert staff with PIN hashes from core's frozen test vectors
    insert into public.staff (
      business_id, employee_no, name, role, pin_hash, store_ids, active
    ) values (
      v_business_id,
      '1001',
      'Ana Cruz',
      'cashier',
      'pbkdf2-sha256$210000$EBESExQVFhcYGRobHB0eHw$QUWEu73gSW-s_VnWieYd3zL5mthl2bHVbl_Nkhbo_-g',
      '{}',
      true
    ) returning id into v_staff_1001;

    insert into public.staff (
      business_id, employee_no, name, role, pin_hash, store_ids, active
    ) values (
      v_business_id,
      '2001',
      'Ben Santos',
      'supervisor',
      'pbkdf2-sha256$210000$ICEiIyQlJicoKSorLC0uLw$dAqG2_ltIBXT5T_w59ZhDEhbMp1LrXb1onpfnAcLYyI',
      '{}',
      true
    ) returning id into v_staff_2001;

    insert into public.staff (
      business_id, employee_no, name, role, pin_hash, store_ids, active
    ) values (
      v_business_id,
      '3001',
      'Carla Reyes',
      'manager',
      'pbkdf2-sha256$210000$MDEyMzQ1Njc4OTo7PD0-Pw$eSReSmImJZ14E5CRxeg9JzAN1dTtGhC6cUO30wNK5fA',
      '{}',
      true
    ) returning id into v_staff_3001;

  end;
end $$;

commit;
