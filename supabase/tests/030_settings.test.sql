begin;
select plan(31);

select tests.create_user('pa@x') as pa \gset
select tests.create_user('ua@x') as ua \gset
select tests.create_user('ub@x') as ub \gset
select tests.create_user('ux@x') as ux \gset
insert into public.platform_admins (user_id) values (:'pa');

select tests.as_user(:'pa');
select public.create_business('{"registeredName":"Biz A","tradeName":"A Cafe","tin":"123456789","registeredAddress":"Addr A","vatRegistered":true}'::jsonb) as a \gset
select public.create_business('{"registeredName":"Biz B","tin":"987654321","headOfficeBranchCode":"00001","registeredAddress":"Addr B","vatRegistered":false}'::jsonb) as b \gset
select ok(:'a' is not null, 'platform admin create_business returns an id');

select tests.as_owner();
insert into public.memberships (business_id, user_id, role) values (:'a', :'ua', 'owner'), (:'b', :'ub', 'owner');

select is((select count(*)::int from public.memberships where business_id in (:'a', :'b')), 2, 'create_business itself creates no membership (only the two seeded)');
select results_eq(
  format('select vat_rate_bp, sc_discount_bp, pwd_discount_bp, rounding from public.tax_settings where business_id = %L', :'a'),
  $$values (1200, 2000, 2000, 'truncate')$$, 'tax_settings PH defaults');
select is((select vat_rate_bp from public.tax_settings where business_id = :'b'), 0, 'non-VAT business gets vat_rate_bp 0');
select is((select head_office_branch_code from public.businesses where id = :'a'), '00000', 'head office branch code defaults');
select is((select count(*)::int from public.sales_categories where business_id = :'a' and service_charge_bp = 0), 2, '2 categories, no service charge');
select is((select count(*)::int from public.tender_types where business_id = :'a'), 3, '3 tenders');
select is((select count(*)::int from public.void_reasons where business_id = :'a'), 12, '12 void reasons');
select is((select count(distinct kind)::int from public.void_reasons where business_id = :'a'), 3, 'void reasons cover all kinds');

select tests.as_user(:'ux');
select throws_ok($$select public.create_business('{"registeredName":"X","tin":"111111111","registeredAddress":"x","vatRegistered":true}'::jsonb)$$,
  '42501', 'not_platform_admin', 'ordinary user cannot create_business');
select tests.as_anon();
select throws_ok($$select public.create_business('{"registeredName":"X","tin":"111111111","registeredAddress":"x","vatRegistered":true}'::jsonb)$$,
  '42501', null, 'anon cannot create_business');

-- Isolation
select tests.as_user(:'ub');
select is((select count(*)::int from public.tax_settings), 1, 'ub sees only its tax_settings');
select is((select count(*)::int from public.void_reasons where business_id = :'a'), 0, 'ub cannot see A void reasons');
select is((select count(*)::int from public.sales_categories where business_id = :'a'), 0, 'ub cannot see A categories');
select is((select count(*)::int from public.tender_types where business_id = :'a'), 0, 'ub cannot see A tenders');

-- Owner edits
select tests.as_user(:'ua');
update public.tax_settings set rounding = 'half-up' where business_id = :'a';
select results_eq(format('select version, rounding from public.tax_settings where business_id = %L', :'a'),
  $$values (2, 'half-up')$$, 'owner update bumps version; half-up accepted');
select throws_ok(format('update public.tax_settings set rounding = %L where business_id = %L', 'half_up', :'a'),
  '23514', null, 'half_up rejected');
select throws_ok(format('update public.sales_categories set service_charge_bp = 2500 where business_id = %L', :'a'),
  '23514', null, 'service_charge_bp 2500 rejected');
select throws_ok(format('update public.tax_settings set version = 99 where business_id = %L', :'a'),
  '42501', null, 'version not directly writable');
select throws_ok(format('insert into public.tax_settings (business_id) values (%L)', :'a'),
  '42501', null, 'API roles cannot insert tax_settings');
with u as (update public.tax_settings set vat_rate_bp = 0 where business_id = :'b' returning 1)
select is((select count(*)::int from u), 0, 'owner A cannot update B tax settings');
select lives_ok(format('insert into public.tender_types (business_id, code, name, kind) values (%L, %L, %L, %L)', :'a', 'MAYA', 'Maya', 'ewallet'),
  'owner can add a tender');
select throws_ok(format('insert into public.void_reasons (business_id, code, label, kind) values (%L, %L, %L, %L)', :'a', 'OTHER', 'dup', 'refund'),
  '23505', null, 'void reason code unique per business and kind');
select throws_ok(format('insert into public.void_reasons (business_id, code, label, kind) values (%L, %L, %L, %L)', :'b', 'X', 'x', 'refund'),
  '42501', null, 'owner A cannot insert for B');
select throws_ok(format('delete from public.tender_types where business_id = %L', :'a'),
  '42501', null, 'tenders cannot be deleted');

-- platform_settings
select tests.as_user(:'ux');
select throws_ok($$insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on)
  values ('S', 'x', '123456789', 'ACC', '2026-01-01')$$, '42501', null, 'ordinary user cannot insert platform_settings');
select tests.as_user(:'pa');
select lives_ok($$insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on)
  values ('S', 'x', '123456789', 'ACC', '2026-01-01')
  on conflict (id) do update set supplier_name = excluded.supplier_name$$, 'platform admin inserts platform_settings');
select throws_ok($$insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on)
  values ('S2', 'x', '123456789', 'ACC', '2026-01-01')$$, '23505', null, 'only one platform_settings row');
select lives_ok($$update public.platform_settings set supplier_name = 'S3'$$, 'platform admin updates platform_settings');
select tests.as_user(:'ux');
select is((select supplier_name from public.platform_settings), 'S3', 'authenticated users can read platform_settings');
with u as (update public.platform_settings set supplier_name = 'Hack' returning 1)
select is((select count(*)::int from u), 0, 'ordinary user cannot update platform_settings');

select * from finish();
rollback;
