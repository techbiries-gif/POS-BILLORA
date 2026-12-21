# Graph Report - pos-base  (2026-12-11)

## Corpus Check
- 712 files · ~482,716 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 19 file(s) not represented in the graph (top: (none) 6, .service 4, .timer 2)

## Summary
- 5198 nodes · 15845 edges · 174 communities (146 shown, 28 thin omitted)
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 1121 edges (avg confidence: 0.92)
- Token cost: 1,745,101 input · 0 output

## Graph Freshness
- Built from commit: `6d015f28`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Page 5 - Table of Contents (FO20.8-FO26.5)
- A.12 Generating FX Report Log
- Tables, Sales Categories & Refunds
- Page 8 - FO1 Security Features / FO1.1 Login by PIN
- print-helper/test/print.test.ts
- End of Day & Grand Totals
- api/server.ts
- src/index.ts
- Tender Screen
- Building Permits
- till/src/App.tsx
- package.json
- BIR Compliance Checklist
- useSupabase
- Blank Page
- db/journal.ts
- cartStore.ts
- e2e-day.test.ts
- Tasks
- Tasks
- build_board.py
- 2. The decision loop
- OriginsTest.kt
- POS foundations — decision record
- JournalEvent
- Release 1 design — compliance-first POS
- Mock brief: POS sales screen (shared by all three options)
- Decision board JSON
- CLAUDE.md
- 2026-12-07
- Button
- compilerOptions
- Customer Receipt
- Functions Menu (POS function grid)
- core/package.json
- snapshot.ts
- with
- ref_vitest
- verifyPin
- storesData.ts
- TransactionsScreen.tsx
- adjustment-slip.test.ts
- fakeHub.ts
- App.tsx
- reading-report.test.ts
- src/server.ts
- router
- retire.test.tsx
- updater.ts
- JobStore
- .prettierrc.json
- pnpm-workspace.yaml
- helper.conformance.ts
- Sales.test.tsx
- printer.test.ts
- Tasks
- hub/test/print.test.ts
- Tasks
- centavos
- cert.ts
- backoffice/package.json
- hub/src/config.ts
- reports.ts
- with
- till-retire.test.ts
- print-helper/package.json
- JournalEvent
- escpos-transport/package.json
- Spec page 23: FO6.1/FO6.2 kitchen order printing, FO7 Order Modifiers, FO7.1, FO7.2 Custom Modifiers
- verifyChain
- .parsePrint
- VOID Button
- PLU (Item)
- hub-address/handler.ts
- Page 4 - Table of Contents (FO8.7-FO20.7)
- renderBytes
- fakeHub.ts
- hub-credential/handler.ts
- HelperRouter
- escpos-transport/src/index.ts
- ServiceLifecycleTest.kt
- Spec page 67: FO26.2 Types of Reports, FO26.3 Reports - POS Groups
- @tanstack/react-query
- e2e.test.ts
- Hub installation runbook (for the setup team)
- cloud-contract/package.json
- helper-real.spec.ts
- systemd.test.ts
- supabase/package.json
- r2-kit-mod-tax: paid add-ons on the BIR sales invoice (576 px)
- ops/install.sh
- HelperService.kt
- printer.ts
- FirstRunPrompts
- lib.mjs
- FakePrinter
- JobStoreTest.kt
- 2026-12-07 — hub
- seed.ts
- daylight/package.json
- set-staff-pin/handler.test.ts
- with
- Print Helper Setup Guide
- env
- supabase-admin.ts
- jobs
- steps
- till/package.json
- on
- invite-owner/handler.ts
- jobs.ts
- @playwright/test
- reboot-check.sh script
- run-conformance.sh
- Print helper conformance suite
- build
- linux/install.sh
- uninstall.sh
- update.ts
- _shared/pin.ts
- serve-till.ts
- sampleStoreMaster
- parsePluCsv.ts
- compilerOptions
- compilerOptions
- compilerOptions
- tsconfig.base.json
- cloud-contract/tsconfig.json
- escpos-transport/tsconfig.json
- helperClient.ts
- hub/tsconfig.json
- SignIn
- compilerOptions
- PrintApiTest
- repoRoot
- Tasks
- dependencies
- createPrinter
- Spec page 72: FO27 Bottle Management, FO28 StockTracking
- durability.test.ts
- FakeHub
- scripts
- system-day.spec.ts
- make-icons.mjs
- compilerOptions
- test/build.test.ts
- scripts
- Dialog
- Release 2 front of house: mock briefs (round 10)
- till/vite.config.ts
- add-apk-to-manifest.test.mjs
- Release 1 — `packages/core` + monorepo scaffold Implementation Plan
- fake-indexeddb
- repair.test.tsx
- helper.conformance.ts
- page.ts
- retire.spec.ts
- MasterData
- purity.test.ts
- HubHooks
- StoreMasterData
- pos-base — progress and handoff
- src/server.ts
- deno.d.ts
- FakeHelper

## God Nodes (most connected - your core abstractions)
1. `JournalEvent` - 145 edges
2. `centavos()` - 113 edges
3. `2026-12-07 — hub` - 101 edges
4. `2026-12-07` - 93 edges
5. `sampleMaster()` - 82 edges
6. `CoreError` - 79 edges
7. `UserId` - 79 edges
8. `useSupabase()` - 71 edges
9. `Invoice` - 70 edges
10. `2026-12-07 — till` - 69 edges

## Surprising Connections (you probably didn't know these)
- `Task 26 [sonnet]: LAN end-to-end test` --references--> `FakeCloud`  [INFERRED]
  docs/plans/2026-12-05-r1-hub.md → apps/hub/test-support/fake-cloud.ts
- `Task 2 [haiku]: `packages/core` skeleton + purity guard` --references--> `CoreError`  [INFERRED]
  docs/plans/2026-12-05-r1-core.md → packages/core/src/errors.ts
- `Task 27 [haiku]: Print helper downloads and minimum version` --references--> `HelperInfo`  [INFERRED]
  docs/plans/2026-12-05-r1-hub.md → apps/hub/contract/index.ts
- `Task 13: Payment screen and sale completion [sonnet]` --references--> `TenderType`  [INFERRED]
  docs/plans/2026-12-05-r1-till.md → packages/core/src/catalog/types.ts
- `Global Constraints` --references--> `Centavos`  [INFERRED]
  docs/plans/2026-12-05-r1-cloud.md → packages/core/src/money/centavos.ts

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Building-office permit issuance requirements** — permit_plumbing_permit, raptor_electrical_permit, permit_building_permit, raptor_notice_of_construction, raptor_certificate_of_completion, raptor_building_official [EXTRACTED 1.00]
- **Changi Rewards transaction flow (assign/enquire card -> member data -> receipt points, online/offline)** — raptor_cr_assign_card, raptor_cr_enquiry, raptor_changi_rewards_card, raptor_changi_rewards_member_data, raptor_cr_points_on_receipt, raptor_cr_offline_processing, raptor_receipt [EXTRACTED 1.00]
- **Customer Info capture flow (Function -> Customer Info -> Buyer Type -> Passenger form -> Tender -> Receipt)** — raptor_function_menu, raptor_customer_info, raptor_buyer_type, raptor_customer_info_screen, raptor_tender_screen, raptor_receipt [EXTRACTED 1.00]
- **Customer info capture flow (Buyer Type -> passenger details -> receipt)** — raptor_spec_a_3, raptor_spec_a_4, raptor_buyer_type, raptor_customer_info_screen, raptor_passenger_data, raptor_sales_receipt [EXTRACTED 1.00]
- **Customer Info Edit Flow (A.8)** — raptor_sales_screen, raptor_function_menu, raptor_customer_info, raptor_buyer_type, raptor_customer_info_screen, raptor_tender_screen [EXTRACTED 1.00]
- **Raptor discount types (bill/item x fixed %/fixed $/open %/open $)** — raptor_spec_fo23_1, raptor_spec_fo23_2, raptor_spec_fo23_3, raptor_spec_fo23_4, raptor_spec_fo23_6, raptor_spec_fo23_7, raptor_spec_fo23_8 [EXTRACTED 1.00]
- **A.7 Edit Customer Info flow** — raptor_sales_screen, raptor_tender_screen, raptor_buyer_type_screen, raptor_customer_info_screen, raptor_function_menu, raptor_receipt [EXTRACTED 1.00]
- **End of Day closing flow (Z report + cash declare)** — raptor_z_report, raptor_spec_fo26_8, raptor_cash_declare_screen, raptor_fx_rate, raptor_end_of_day [EXTRACTED 1.00]
- **FO34 External System Integrations** — raptor_spec_fo34_1, raptor_spec_fo34_2, raptor_spec_fo34_3, raptor_spec_fo34_4 [EXTRACTED 1.00]
- **FIPO cash float lifecycle and Z report ordering** — raptor_spec_fo25_1, raptor_spec_fo25_2, raptor_z_shift_report, raptor_z_day_report, raptor_cash_drawer [EXTRACTED 1.00]
- **FO20 Promotion Types (pages 47-50)** — raptor_spec_fo20_5, raptor_spec_fo20_6, raptor_spec_fo20_7, raptor_spec_fo20_8, raptor_spec_fo20_9, raptor_spec_fo20_10, raptor_spec_fo20_11, raptor_spec_fo20_12 [EXTRACTED 1.00]
- **FO21 Membership Sub-features** — raptor_spec_fo21_1, raptor_spec_fo21_2, raptor_spec_fo21_3, raptor_spec_fo21_4, raptor_spec_fo21_5, raptor_spec_fo21_6, raptor_spec_fo21_7, raptor_spec_fo21_8, raptor_spec_fo21_9 [EXTRACTED 1.00]
- **FX appendix sections A.11-A.15** — raptor_spec_a_11, raptor_spec_a_12, raptor_spec_a_13, raptor_spec_a_14, raptor_spec_a_15 [EXTRACTED 1.00]
- **FX conversion flow (Functions menu -> FX Converter -> FX Rate table, SGD base)** — raptor_function_menu, raptor_fx_converter, raptor_fx_rate, raptor_base_currency_sgd [EXTRACTED 1.00]
- **FX Rate Reject Flow (A.10)** — raptor_operator_sign_in, raptor_fx_rate_update_prompt, raptor_fx_rate, raptor_foreign_currency_download_exrate_receipt [EXTRACTED 1.00]
- **Grand Total Calculation (discount -> service charge -> GST -> rounding)** — raptor_receipt, raptor_service_charge, raptor_gst, raptor_rounding [EXTRACTED 1.00]
- **Menu configuration features FO10** — raptor_spec_fo10_1, raptor_spec_fo10_2, raptor_spec_fo10_3, raptor_spec_fo10_4, raptor_spec_fo10_5 [EXTRACTED 1.00]
- **Operator Login Methods (FO1)** — raptor_spec_fo1_1, raptor_spec_fo1_2, raptor_spec_fo1_3, raptor_spec_fo1_4 [EXTRACTED 1.00]
- **Payment settlement features (FO19)** — raptor_spec_fo19_1, raptor_spec_fo19_2, raptor_spec_fo19_3, raptor_spec_fo19_4, raptor_spec_fo19_5, raptor_spec_fo19_6 [EXTRACTED 1.00]
- **Promotion types (Stay On, Automatic, Member, PLU %)** — raptor_spec_fo20_1, raptor_spec_fo20_2, raptor_spec_fo20_3, raptor_spec_fo20_4 [EXTRACTED 1.00]
- **Receipt totals calculation** — raptor_receipt, raptor_service_charge, raptor_gst [EXTRACTED 1.00]
- **Receipt Refund Flow (RFND, receipt#, confirm, reason)** — raptor_rfnd_button, raptor_receipt_number, raptor_refund_confirmation, raptor_refund_reason, raptor_refund [EXTRACTED 1.00]
- **Selectable report types on Manager Report** — raptor_operator_report, raptor_sales_report, raptor_group_report, raptor_department_report, raptor_plu_report, raptor_item_discount_report, raptor_sales_category_report, raptor_stock_report, raptor_vat_summary_report [EXTRACTED 1.00]
- **Time Attendance Sign-in Flow** — raptor_time_attd_button, raptor_swipe_card, raptor_fingerprint_scanner, raptor_employee, raptor_time_attendance_record [EXTRACTED 1.00]
- **Refund via View Trans (closed tables, date filter, refresh, refund)** — raptor_view_trans_button, raptor_transactions_screen, raptor_sales_status_filter, raptor_table_open_date_filter, raptor_refund [EXTRACTED 1.00]
- **Void management: types, limits, permissions, reasons** — raptor_void_promo, raptor_spec_fo5_7, raptor_spec_fo5_8, raptor_spec_fo5_9, raptor_spec_fo5_10, raptor_pre_send_void, raptor_void_remarks_screen [EXTRACTED 1.00]
- **FO5 Void modes** — raptor_spec_fo5_1, raptor_spec_fo5_2, raptor_spec_fo5_3, raptor_spec_fo5_4, raptor_spec_fo5_5, raptor_spec_fo5_6 [EXTRACTED 1.00]
- **Whole Bill Refund Flow** — raptor_view_trans_button, raptor_transactions_screen, raptor_sales_status_filter, raptor_bill, raptor_refund_reason, raptor_refund_confirmation [EXTRACTED 1.00]
- **BIR audit-trail integrity controls (grand total, reset counter, sequential numbering, OR numbering)** — raptor_accumulated_grand_total, raptor_reset_counter, raptor_transaction_sequence_number, raptor_official_receipt [INFERRED 0.85]
- **Sales data persistence requirements (central server, EJ, 3-year retention)** — raptor_central_server, raptor_electronic_journal, raptor_data_retention, raptor_non_volatile_memory [INFERRED 0.85]
- **Ancillary permits under the Building Permit** — permit_architectural_permit, permit_civil_structural_permit, permit_plumbing_permit, permit_building_permit [INFERRED 0.85]
- **Philippine SC/PWD VAT-exempt discount computation** — raptor_sc_pwd_discount, raptor_vat_exempt_sales, raptor_vatable_sales, raptor_pwd_discount_config, raptor_z_report [INFERRED 0.85]
- **Bill header context (table, covers, receipt)** — raptor_table_number, raptor_covers, raptor_receipt_number, raptor_sales_screen [INFERRED 0.85]
- **Bill/table restructuring operations (transfer, split, divide, combine)** — raptor_spec_fo15_1, raptor_spec_fo15_2, raptor_spec_fo16_1, raptor_spec_fo17_1, raptor_spec_fo18_1 [INFERRED 0.85]
- **Bill total calculation (discount, service charge, GST, rounding)** — raptor_spec_fo23, raptor_service_charge, raptor_gst, raptor_rounding, raptor_receipt [INFERRED 0.85]
- **CAG Customer Info Capture Flow** — raptor_spec_a_3, raptor_spec_a_4, raptor_spec_a_5, raptor_spec_a_6, raptor_spec_a_7, raptor_spec_a_8 [INFERRED 0.85]
- **CAG FX Rate Acceptance and Reporting Flow** — raptor_spec_a_9, raptor_spec_a_10, raptor_spec_a_11, raptor_spec_a_12, raptor_spec_a_13, raptor_spec_a_14, raptor_spec_a_15 [INFERRED 0.85]
- **FX rate update lifecycle: FTP delivery, POS accept/reject, acceptance reporting** — raptor_ftp_server, raptor_fx_rate_file, raptor_rate_exchange_cag, raptor_fx_rate_update_prompt, raptor_foreign_exchange_statistic_report, raptor_fx_log [INFERRED 0.85]
- **Kitchen order flow: modifiers to kitchen printer ticket** — raptor_spec_fo7_1, raptor_spec_fo7_2, raptor_spec_fo7_3, raptor_kitchen_printer, raptor_kitchen_order_ticket, raptor_spec_fo6_1 [INFERRED 0.85]
- **PLU master data maintenance** — raptor_plu, raptor_plu_list_screen, raptor_amend_plu_screen, raptor_department, raptor_spec_fo8_3, raptor_spec_fo8_4 [INFERRED 0.85]
- **PLU ordering variants (qty, weight, set menu, rental)** — raptor_spec_fo8_6, raptor_spec_fo8_7, raptor_spec_fo8_8, raptor_spec_fo8_9 [INFERRED 0.85]
- **Receipt total calculation (subtotal + service charge + GST)** — raptor_receipt, raptor_service_charge, raptor_gst [INFERRED 0.85]
- **Sales category drives taxes and charges** — raptor_sales_category, raptor_gst, raptor_service_charge, raptor_delivery_charge, raptor_add_edit_category_dialog [INFERRED 0.85]
- **Stock tracking: count-down, adjust in, stock report** — raptor_spec_fo28_1, raptor_spec_fo28_2, raptor_stock_count_down, raptor_stock_report, raptor_plu [INFERRED 0.85]

## Communities (174 total, 28 thin omitted)

### Community 0 - "Page 5 - Table of Contents (FO20.8-FO26.5)"
Cohesion: 0.10
Nodes (45): Raptor Spec p.49 - FO20.9 Preset Coupons / FO20.10 Random Coupons, Page 5 - Table of Contents (FO20.8-FO26.5), Raptor Spec p.51 - FO21 Membership / FO21.1 Membership Module / FO21.2 Membership Class, Raptor Spec p.52 - FO21.3 Membership Types, Raptor Spec p.53 - FO21.4 Membership Residence / FO21.5 Membership Office, Raptor Spec p.54 - FO21.6 Home Delivery / FO21.7 Find Function, Raptor Spec p.55 - FO21.8 Member List / FO21.9 Member Details, Raptor Spec Page 56 - FO21.10 Member Purchases (+37 more)

### Community 1 - "A.12 Generating FX Report Log"
Cohesion: 0.27
Nodes (13): Spec p140: A.11 FX Acceptance Reports - Step1 run FX Reporting.exe, Step2 set date range in Form FX Report, Spec p141: A.11 Step3 press Statistic Report, Step4 Foreign Exchange Statistic Report generated, Spec p142: A.12 Generating FX Report Log - Steps 1-3 run FX Reporting program, set dates, press Statistic Report, Spec p143: A.12 Step4 report generated, Step5 open FXLog folder, Spec p144: A.12 Step6 FX Reporting program generates CAGFX Main/Detail Accepted/Rejected log files, Spec p145: A.13 File is placed in FTP Server - FX file dropped on FTP, POS receives FX file (RateExchangeCAG.exe), Foreign Exchange Statistic Report, Form FX Report screen (+5 more)

### Community 2 - "Tables, Sales Categories & Refunds"
Cohesion: 0.09
Nodes (50): Spec p13 - FO3 Auto/Manual Table Numbering / FO3.1 Auto Table Numbering, Spec p14 - FO3.2 Manual Table Numbering, FO4 Covers / FO4.1, Spec p15 - FO4.2 Update Covers, Spec page 36 - FO11 Kitchen Talk, FO12 View Trans, FO12.1 Open Tables, Raptor Spec page 38 (FO13 Refund: Whole Bill & Manual/Partial Refund), Spec page 78: Appendix A CAG Customized Specification V1.1 cover page (Raptor Touch POS System), Spec page 79: Appendix A.1 Whole Bill Refund steps 1-2 (main sales screen, View Trans transactions window), Spec page 80: A.1 Whole Bill Refund steps 3-4 (Sales Status Closed Tables, select a bill) (+42 more)

### Community 3 - "Page 8 - FO1 Security Features / FO1.1 Login by PIN"
Cohesion: 0.10
Nodes (33): Page 2 - Introduction and Notice to Readers, Spec page 75: FO31 Time Attendance / FO31.1 Employee Number or Swipe Card (keypad UI, sign-in confirm, success banner), Spec page 76: FO31.2 Time Attendance Fingerprint; FO32 Seat Numbering / FO32.1 Assign Seat Number, Page 8 - FO1 Security Features / FO1.1 Login by PIN, Page 9 - FO1.2 Login by Card, OP Sign-In screen and Sales screen, Page 10 - FO1.3 Login by Fingerprints / FO1.4 Login by RFID, Page 1 - Cover: Raptor Touch POS System Front Office Functionalities User Documentation V1.1, Bill / Transaction (+25 more)

### Community 4 - "print-helper/test/print.test.ts"
Cohesion: 0.08
Nodes (34): HELPER_PORT, dataDirFor(), LEVELS, loadConfig(), LogLevel, PLACEHOLDER_HUB_DOMAIN, DROPPED, FileLogger (+26 more)

### Community 5 - "End of Day & Grand Totals"
Cohesion: 0.10
Nodes (44): Raptor Spec page 39 (FO13.3 Refund reason, FO14 Bill Adjustment), Spec page 66: FO26 Reports / FO26.1 Reports Function (Manager Report screen), Spec page 68: FO26.4 X Reports, FO26.5 Z Reports, Spec page 69: FO26.6 Previewing Reports (X only) - sample preview screens, Spec page 70: FO26.7 Printing Reports - sample printed X Sales Day Report, Spec page 71: FO26.8 Cash Declare, FO26.9 X/Z Report History, Permits scan 12: Handwritten notes - POS machine, DAT file, PEZA, SC/PWD VAT-exempt discount computation, Permits scan 13: Back Office Z-Report (Consolidated) 09/24/2023 - Rustan Coffee, SM City Marilao (+36 more)

### Community 6 - "api/server.ts"
Cohesion: 0.05
Nodes (92): makeRequireTill(), EventsRouteDeps, registerEventsRoute(), InvoicesRouteDeps, registerInvoicesRoute(), MasterRouteDeps, registerMasterRoute(), PairRouteDeps (+84 more)

### Community 7 - "src/index.ts"
Cohesion: 0.07
Nodes (72): CartView, 2026-12-11 — pre-merge review fixes, Task 3: Stores, printers and tills with BIR registration fields `[sonnet]`, Task 5: Catalog — departments, PLUs, 10 price levels, `import_plus()` `[sonnet]`, Task 10 [sonnet]: Invoice model, payments, serial format, Task 14: SC/PWD flow [sonnet], computeRefund(), remainingLines() (+64 more)

### Community 8 - "Tender Screen"
Cohesion: 0.16
Nodes (17): Raptor Spec page 40 (FO15 Transferring of Table/Items), Raptor Spec page 42 (FO18 Combine Table, FO19.1 Payment Modes), Raptor Spec page 43 (FO19.2 Split Payment, FO19.3 FOC), Spec page 77: FO32.2 View Seat Number; FO33 Vouchers / FO33.1 Voucher Tracking; FO34 Integrated with other Systems, FOC (Free of Charge) Media, On-screen QWERTY Keyboard, FO15.1 Transfer Table Function, FO15.2 Transfer Item (+9 more)

### Community 9 - "Building Permits"
Cohesion: 0.14
Nodes (30): Permits scan 10: Electrical Permit NBC Form A-03 (front) - City of Valenzuela, Permits scan 11: Electrical Permit (back) - Boxes 6-8, processing, action taken, conditions, Permits scan 9: Plumbing Permit (back) - Boxes 7-9, processing, action taken, conditions, Permits p2 - Unified Application Form for Building Permit, Locational Clearance and FSEC (front), Permits p3 - Unified Application Form Box 6 Assessed Fees (back), Permits p4 - Architectural Permit NBC Form A-01 (front), Permits p5 - Architectural Permit Boxes 7-9 processing/action taken (back), Permits p6 - Civil/Structural Permit NBC Form A-02 (front) (+22 more)

### Community 10 - "till/src/App.tsx"
Cohesion: 0.47
Nodes (4): hubText(), PRINT_TEXT, StatusBar(), StatusBarProps

### Community 11 - "package.json"
Cohesion: 0.13
Nodes (19): devDependencies, eslint@^9, eslint-config-prettier@^9, prettier@^3, typescript@~5, typescript-eslint@^8, vitest@^2, @vitest/coverage-v8@^2 (+11 more)

### Community 12 - "BIR Compliance Checklist"
Cohesion: 0.19
Nodes (19): Checklist p192: Annex E BIR Accreditation Checklist - Technical Aspect items 1-9, Checklist p193: Annex E items 10-21 (training mode, receipts, server, EJ, retention), Checklist p194: Annex E items 22-25 (VAT separation, VAT report, void monitoring, receipt data), Non-resettable Accumulated Grand Total, BIR (Bureau of Internal Revenue), Annex E Functional and Technical Evaluation/Appraisal Checklist of Sales Machines / Sales Receipting System Software, Central Back-end Server (CAS), Daily Sales Reading Report (+11 more)

### Community 13 - "useSupabase"
Cohesion: 0.07
Nodes (80): Button(), ButtonProps, ConfirmDialog(), ConfirmDialogProps, Field(), FieldProps, Table(), TableProps (+72 more)

### Community 15 - "db/journal.ts"
Cohesion: 0.03
Nodes (91): createJournal(), EventDraft, JournalDeps, JournalIntegrityError, JournalWriteError, DeviceIdentity, DeviceRow, DraftRow (+83 more)

### Community 16 - "cartStore.ts"
Cohesion: 0.05
Nodes (58): setJournal(), createTillDb(), CartStore, cartStore(), createCartStore(), DraftBody, setCartStore(), useCart() (+50 more)

### Community 17 - "e2e-day.test.ts"
Cohesion: 0.05
Nodes (41): State, Task 11: Cart store [sonnet], voidInvoice(), Cart, master, master, { events, env }, adoboInvoice() (+33 more)

### Community 18 - "Tasks"
Cohesion: 0.06
Nodes (32): Compliance rules covered, Decided, File structure, Global Constraints, Release 1 — Cloud (Supabase + Back Office) Implementation Plan, Review Focus, Task 11: RLS coverage and cross-tenant matrix test `[sonnet]`, Task 12: Hubs and the hub credential Edge Function (claim / replace / revoke) `[sonnet]` (+24 more)

### Community 19 - "Tasks"
Cohesion: 0.10
Nodes (19): Compliance rules covered, Decided, File Structure, Global Constraints, Interfaces I provide — `@pos-base/print-helper/contract`, Order and parallelism, Release 1 — Print Helper (`apps/print-helper`, `apps/print-helper-android`) Implementation Plan, Review Focus (+11 more)

### Community 20 - "build_board.py"
Cohesion: 0.11
Nodes (8): main(), validate(), walk(), attach(), mark(), mark(), mark(), mark()

### Community 21 - "2. The decision loop"
Cohesion: 0.17
Nodes (11): 1. The team, 2. The decision loop, 3. Build, 4. Report, a. Find the decisions, b. Three options, every time, c. Anything visual gets high-fidelity mockups, d. Publish the board (+3 more)

### Community 22 - "OriginsTest.kt"
Cohesion: 0.16
Nodes (6): Origins, OriginsTest, PrivateHostsTest, readResource(), Task 8 [sonnet]: Android helper app — foreground service and loopback server, Release 1 build — print helper

### Community 23 - "POS foundations — decision record"
Cohesion: 0.11
Nodes (17): Notes, Notes, Notes, Notes, Notes, Notes, POS foundations — decision record, Pre-merge review fixes — 2026-12-11 (+9 more)

### Community 24 - "JournalEvent"
Cohesion: 0.05
Nodes (52): activeUsers(), Journal, journal(), TillStateStore, PrintOptions, PrintOutcome, dayToClose(), formatLocal() (+44 more)

### Community 25 - "Release 1 design — compliance-first POS"
Cohesion: 0.29
Nodes (6): Architecture (decided), Cross-plan reconciliation (orchestrator, 2026-12-05), Goal, Open items for managers to surface (do not guess — return 3 options), Orchestrator's calls (not on the board; change freely if a manager finds a reason), Release 1 design — compliance-first POS

### Community 26 - "Mock brief: POS sales screen (shared by all three options)"
Cohesion: 0.40
Nodes (4): Content (use exactly), Mock brief: POS sales screen (shared by all three options), Output, Tokens (light theme)

### Community 27 - "Decision board JSON"
Cohesion: 0.50
Nodes (3): Decision board JSON, Mockups, Rules

### Community 29 - "2026-12-07"
Cohesion: 0.13
Nodes (43): KNOWN, PluImportRow, PRICE_COLUMNS, TAX, 2026-12-07, 2026-12-07 — cloud, 2026-12-07 — till, Interfaces I need (+35 more)

### Community 30 - "Button"
Cohesion: 0.05
Nodes (52): pinMessage(), PinOutcome, useSecondTick(), IDLE_MS, LOCK_MS, LoginResult, MAX_TRIES, Role (+44 more)

### Community 31 - "compilerOptions"
Cohesion: 0.13
Nodes (15): compilerOptions, declaration, esModuleInterop, exactOptionalPropertyTypes, lib, module, moduleResolution, noFallthroughCasesInSwitch (+7 more)

### Community 32 - "Customer Receipt"
Cohesion: 0.07
Nodes (59): Spec p.102 - Changi Millionaire receipt printout, Spec p.106 - A.3 Steps 6-7 Make Payment and receipt printed, Spec p11 - FO2 Multiple Sales Categories / FO2.1 Sales Category screen, Page 111 - Receipt printed with buyer code (Step 9), Spec p12 - Add/Edit Category configuration dialogs (Dine In vs Take Away), Page 126 - A.7 Step 14: receipt printed, Spec page 37 - FO12.2 Closed Tables, FO12.3 Reprint Receipts, Raptor Spec p.47 - FO20.5 PLU Promotion by Value / FO20.6 Group Promotion by Percentage (+51 more)

### Community 33 - "Functions Menu (POS function grid)"
Cohesion: 0.08
Nodes (68): Spec p.103 - A.3 Option To Enter Customer Info Screen, Step 1 Order item, Spec p.104 - A.3 Steps 2-3 Press Tender, select Buyer Type nationality, Spec p.105 - A.3 Steps 4-5 Travelling Passenger details form, Spec p.107 - A.4 Customer Information Entry any time before payment, Steps 1-2, Spec p.108 - A.4 Steps 3-4 Functions screen Customer Info, Buyer Type, Page 109 - Customer Info passenger form: fill details and press OK (Steps 5-6), Page 110 - Press Tender and Make Payment on Tender Modes screen (Steps 7-8), Page 112 - A.5 Attempt to save info without mandatory field: order item, press Function (+60 more)

### Community 34 - "core/package.json"
Cohesion: 0.13
Nodes (15): dependencies, @noble/hashes@^1, devDependencies, fast-check@^3, @types/node@^22, exports, ./testing, @types/node (+7 more)

### Community 35 - "snapshot.ts"
Cohesion: 0.11
Nodes (15): JournalStats, pad(), pruneSnapshots(), runSnapshotCommand(), SNAPSHOT_RE, SnapshotLog, snapshotOrder(), stamp() (+7 more)

### Community 36 - "with"
Cohesion: 0.06
Nodes (43): name, runs-on, steps, name, runs-on, steps, POS_HUB_DOMAIN, PRINT_HELPER_BUILD_TEST (+35 more)

### Community 37 - "ref_vitest"
Cohesion: 0.06
Nodes (54): App(), AuthProvider(), member, SupabaseProvider(), adminFake(), Reply, Row, setup() (+46 more)

### Community 38 - "verifyPin"
Cohesion: 0.13
Nodes (16): checkPin(), PinCheck, createSession(), verifyUser(), createSupervisor(), rig(), Timer, rig() (+8 more)

### Community 39 - "storesData.ts"
Cohesion: 0.07
Nodes (66): Claim, HubPanel(), call(), issue(), revoke(), HubPanelProps, MESSAGES, RevokeDialog() (+58 more)

### Community 40 - "TransactionsScreen.tsx"
Cohesion: 0.05
Nodes (76): useTillState(), printEvent(), PrintPromptHost(), usePrintFault(), usePrintPrompt(), ReadingSummary(), Row, Rows() (+68 more)

### Community 41 - "adjustment-slip.test.ts"
Cohesion: 0.06
Nodes (66): ApiError, ApiErrorSchema, _BlocksMatchCore, EventsError, EventsErrorSchema, EventsRequest, EventsRequestSchema, EventsResponse (+58 more)

### Community 42 - "fakeHub.ts"
Cohesion: 0.07
Nodes (8): DIST, MIME, PairingCodeEntry, PrintMode, readBody(), serveStatic(), startFakeHub(), TillStore

### Community 43 - "App.tsx"
Cohesion: 0.06
Nodes (56): PageHeader(), SignOutButton(), NotFound(), RequireAuth(), RequirePlatformAdmin(), SessionContext, SessionState, ui() (+48 more)

### Community 44 - "reading-report.test.ts"
Cohesion: 0.06
Nodes (43): dependencies, acme-client@^5, better-sqlite3@^11, fastify@^5, pino@^9, @pos-base/cloud-contract@workspace:*, @pos-base/core@workspace:*, @pos-base/escpos-transport@workspace:* (+35 more)

### Community 45 - "src/server.ts"
Cohesion: 0.08
Nodes (32): base64DecodedSize(), Equals, HELPER_API_VERSION, HELPER_NAME, HelperError, HelperHello, HelperPrintRequest, HelperPrintResult (+24 more)

### Community 46 - "router"
Cohesion: 0.14
Nodes (5): HelperRouterTest, PrintHandler, HelperServerWireTest, req(), router()

### Community 47 - "retire.test.tsx"
Cohesion: 0.11
Nodes (21): lastInvoiceDocumentNo(), SealDeps, sealIfReady(), SealOutcome, startSealer(), canStartSale(), currentTillStatus(), RETIRING_CLOSE_SHIFT_TEXT (+13 more)

### Community 48 - "updater.ts"
Cohesion: 0.04
Nodes (71): arg(), buildRelease(), BuildReleaseOpts, copyTree(), DEFAULT_SYSTEMD_DIR, main(), RELEASE_PUBLIC_KEY_PEM, anyOpenShift() (+63 more)

### Community 49 - "JobStore"
Cohesion: 0.18
Nodes (6): JobExecution, JobOutcome, JobRecord, JobStatus, JobStore, JobStoreTest

### Community 50 - ".prettierrc.json"
Cohesion: 0.50
Nodes (3): printWidth, singleQuote, trailingComma

### Community 53 - "helper.conformance.ts"
Cohesion: 0.10
Nodes (19): countOps(), sim(), Fixtures, hasDrawer(), textOf(), hasDrawer(), textOf(), connect() (+11 more)

### Community 54 - "Sales.test.tsx"
Cohesion: 0.09
Nodes (44): pesos(), toCentavos(), COLUMNS, DailyRow, DailySales(), Money(), plural(), CSV_HEADER (+36 more)

### Community 55 - "printer.test.ts"
Cohesion: 0.12
Nodes (44): clockTime(), dateTimeSeconds(), 2026-12-11 — second review fixes, Task 18 [sonnet]: ESC/POS commands and print document, Task 22 [sonnet]: `printDocFor` and electronic-journal text, Interfaces I provide (hub → till, hub → ops), MasterDataSnapshot, drawerKickBytes() (+36 more)

### Community 56 - "Tasks"
Cohesion: 0.05
Nodes (46): UnsupportedDeviceScreen(), createMasterData(), doRefresh(), load(), Decided, File Structure, From cloud / backoffice, From hub — `@pos-base/hub/contract` (hub plan Task 6), HTTPS on the LAN (+38 more)

### Community 57 - "hub/test/print.test.ts"
Cohesion: 0.06
Nodes (17): PrintJobState, PrintRouteDeps, NotReprintableError, NotResolvableError, PrintQueue, Row, SourceNotSyncedError, toStatus() (+9 more)

### Community 58 - "Tasks"
Cohesion: 0.11
Nodes (17): Task 10 [sonnet]: `packages/escpos-transport` — printer simulator (test support + dev CLI), Task 11 [sonnet]: TCP transport (shared package), persistent print queue, render, Task 13 [haiku]: Backoff utility, Task 15 [sonnet]: Sync-down worker (StoreMasterData ← cloud) and `/v1/master`, Task 16 [sonnet]: Standalone merge and gap monitoring, Task 18 [sonnet]: Nightly snapshot backup, Task 1 [haiku]: Scaffold `apps/hub`, Task 21 [sonnet]: Status endpoint and status page (+9 more)

### Community 59 - "centavos"
Cohesion: 0.06
Nodes (60): buildDay(), SUP, sampleSaleBytes(), sealedDay(), ana(), saleDraft(), sale(), sale() (+52 more)

### Community 60 - "cert.ts"
Cohesion: 0.06
Nodes (44): HubOverrides, portOf(), readVersion(), startHub(), startGapMonitor(), Logger, PrintQueueDeps, makeReprintDoc() (+36 more)

### Community 61 - "backoffice/package.json"
Cohesion: 0.05
Nodes (51): dependencies, papaparse@^5.7.1, @pos-base/cloud-contract@workspace:*, @pos-base/core@workspace:*, @pos-base/daylight@workspace:*, react@^18, react-dom@^18, react-router-dom@^6 (+43 more)

### Community 62 - "hub/src/config.ts"
Cohesion: 0.07
Nodes (24): ConfigError, DEFAULTS, envPort(), envStr(), FileConfig, fileSchema, hhmm, hostname (+16 more)

### Community 63 - "reports.ts"
Cohesion: 0.12
Nodes (26): date, EjQuery, PrintBody, RangeQuery, ReadingQuery, registerReportRoutes(), ReportRouteDeps, renderEj() (+18 more)

### Community 65 - "with"
Cohesion: 0.06
Nodes (40): name, runs-on, steps, PGHOST, PGPASSWORD, PGPORT, PGUSER, POSTGRES_PASSWORD (+32 more)

### Community 66 - "till-retire.test.ts"
Cohesion: 0.04
Nodes (77): hubContiguous(), MAX_GAP_ROWS, missingSeqs(), refreshGaps(), tillCursor(), reconcileGapAlerts(), scanGaps(), Failure (+69 more)

### Community 67 - "print-helper/package.json"
Cohesion: 0.08
Nodes (32): dependencies, @pos-base/escpos-transport@workspace:*, zod@^3, devDependencies, esbuild@^0.24, @pos-base/core@workspace:*, postject@1.0.0-alpha.6, tsx@^4 (+24 more)

### Community 68 - "JournalEvent"
Cohesion: 0.07
Nodes (43): Day, CASHIER, HelperClient, TillClient, Serials, PaymentScreenProps, GateDeps, ana (+35 more)

### Community 69 - "escpos-transport/package.json"
Cohesion: 0.13
Nodes (17): devDependencies, @pos-base/core@workspace:*, tsx@^4, @types/node@^22, exports, ./test-support, @pos-base/core, tsx (+9 more)

### Community 70 - "Spec page 23: FO6.1/FO6.2 kitchen order printing, FO7 Order Modifiers, FO7.1, FO7.2 Custom Modifiers"
Cohesion: 0.13
Nodes (22): Spec page 20: Void Promo flow and FO5.7 Post Send Voids, Spec page 21: FO5.8 Void Limits (Operator setup screen) and FO5.9 Void Permissions, Spec page 22: Operator screen with void permissions highlighted, FO5.10 Types of Voids, FO6 Kitchen Orders heading, Spec page 23: FO6.1/FO6.2 kitchen order printing, FO7 Order Modifiers, FO7.1, FO7.2 Custom Modifiers, Spec page 24: Custom Modifier keyboard, FO7.3 Kitchen Instructions (PLU Modifier screen), FO8 PLU heading, Spec page 32 - FO9 Adjust Price Function, FO9.1 Adjust Price, Function Button (POS), FUNCTION Key (+14 more)

### Community 71 - "verifyChain"
Cohesion: 0.07
Nodes (47): nextSale(), retiredChain(), handleApi(), Task 9: Append-only journal and hub sync RPCs `[sonnet]`, Build order (all five plans), Task 17 [sonnet]: PIN hash format and pairing-code hash, 1. Interfaces, Interfaces I need (+39 more)

### Community 72 - ".parsePrint"
Cohesion: 0.16
Nodes (4): PrinterTarget, PrintRequest, PrintRequests, PrintRequestsTest

### Community 73 - "VOID Button"
Cohesion: 0.21
Nodes (18): Spec p16 - FO5 Void Function / FO5.1 Last Item Void, Spec p17 - FO5.2 Selective Void, Spec p18 - FO5.3 Quantity Void, FO5.4 All Void, Spec p19 - FO5.5 Discount Void, FO5.6 Void Promotion, Raptor Spec page 44 (FO19.4 Change Calculation, FO19.5 Room Charge, FO19.6 Tender Mode Display), Discount, Finalise Cash Button, Sold Out Item Status (+10 more)

### Community 74 - "PLU (Item)"
Cohesion: 0.17
Nodes (18): Spec page 25: FO8.1 PLU list screen, FO8.2 PLU Details heading, Spec page 26: FO8.2 Amend PLU/Dept/Group BackOffice screen, Spec page 27: FO8.3 Open Price PLU, Spec page 28: FO8.4 Open Price and Open Item PLU, Spec page 29 - FO8.5 Different Price Levels (Amend PLU screen), Raptor Spec Page 61 - FO23.4 Fixed $ Item Disc, FO23.6 Open $ Bill Disc, Raptor Spec Page 62 - Open % Item Disc, FO23.8 Open $ Item Disc, FO24.1 Deposit, Amend PLU/Dept/Group Screen (+10 more)

### Community 75 - "hub-address/handler.ts"
Cohesion: 0.11
Nodes (18): bad(), createHandler(), Deps, isPrivateIpv4(), RpcResult, setup(), V2, VALUE_1 (+10 more)

### Community 76 - "Page 4 - Table of Contents (FO8.7-FO20.7)"
Cohesion: 0.10
Nodes (34): Spec page 30 - FO8.6 Quantity and PLU Ordering, FO8.7 Weight PLU, Spec page 31 - FO8.8 Set Menu PLU, FO8.9 Rental PLU, Spec page 33 - FO10 Menu: Ease of Access, Multiple Pages, Linked Menus, Spec page 34 - FO10.4 Menu Colors, Spec page 35 - FO10.5 Multilanguage Menu, Page 4 - Table of Contents (FO8.7-FO20.7), Raptor Spec page 41 (FO16 Split Bill, FO17 Divide Bill), Raptor Spec page 45 (FO20 Promotions: Stay On, Automatic) (+26 more)

### Community 77 - "renderBytes"
Cohesion: 0.15
Nodes (22): Align, ALIGN_N, alignCmd(), boldCmd(), CODEPAGE_PC437, CUT_PARTIAL, DRAWER_PIN2, feedCmd() (+14 more)

### Community 79 - "hub-credential/handler.ts"
Cohesion: 0.16
Nodes (13): asRecord(), claim(), createHandler(), Deps, isNotFound(), issueClaimCode(), revoke(), rpcFailure() (+5 more)

### Community 80 - "HelperRouter"
Cohesion: 0.12
Nodes (9): HelperConfig, HelperRequest, HelperResponse, HelperRouter, JsonResult, PrintHandler, HelperServer, CodeStatus (+1 more)

### Community 81 - "escpos-transport/src/index.ts"
Cohesion: 0.25
Nodes (12): HelperResult, Interfaces I need, faultForCode(), SendOptions, sendRaw(), SendResult, interpretStatus(), QUERY (+4 more)

### Community 83 - "Spec page 67: FO26.2 Types of Reports, FO26.3 Reports - POS Groups"
Cohesion: 0.15
Nodes (24): Raptor Spec Page 64 - FO25.1 Float In, Raptor Spec Page 65 - FO25.2 Paid Out, Spec page 67: FO26.2 Types of Reports, FO26.3 Reports - POS Groups, Spec page 74: FO29.2 Service Charges, FO30 Zero Sales, Cash Drawer, Department Report, FIPO Receipt, Group Report (+16 more)

### Community 84 - "@tanstack/react-query"
Cohesion: 0.11
Nodes (25): COLUMNS, PLU_COLUMNS, messageFor(), SetPinDialog(), close(), onKeyDown(), onSubmit(), roleLabel() (+17 more)

### Community 85 - "e2e.test.ts"
Cohesion: 0.11
Nodes (16): RunningHub, renderJob(), config(), CODES, helpers, log, plainDoc(), PRINTER_IP (+8 more)

### Community 86 - "Hub installation runbook (for the setup team)"
Cohesion: 0.20
Nodes (9): Before you start, Checks before you leave, Data rules (BIR), Hub installation runbook (for the setup team), Install the hub software, Pair the hub with the cloud, Printers and tills, Restore (hub PC replaced or disk died) (+1 more)

### Community 87 - "cloud-contract/package.json"
Cohesion: 0.11
Nodes (21): dependencies, @pos-base/core@workspace:*, zod@^3, devDependencies, @types/node@^22, typescript@~5, vitest@^2, exports (+13 more)

### Community 88 - "helper-real.spec.ts"
Cohesion: 0.16
Nodes (10): denyLocalNetworkAccess(), HUB_DOMAIN, HUB_HOST, HUB_ORIGIN, openTillAtProductionOrigin(), ProductionRoute, routeProductionOrigin(), seedStore() (+2 more)

### Community 89 - "systemd.test.ts"
Cohesion: 0.24
Nodes (4): parseIniFile(), readUnitFile(), FORBIDDEN_PATTERNS, getAllFiles()

### Community 90 - "supabase/package.json"
Cohesion: 0.12
Nodes (20): devDependencies, @pos-base/core@workspace:*, @supabase/supabase-js@^2, @types/node@^22, typescript@~5, vitest@^2, @pos-base/core, @supabase/supabase-js (+12 more)

### Community 91 - "r2-kit-mod-tax: paid add-ons on the BIR sales invoice (576 px)"
Cohesion: 0.08
Nodes (23): A: Belongs to its dish, printed as its own line, A — Panel over the menu, B: Each add-on has its own tax settings, B — Step-by-step screens, C — Choices on the order line, C: Folded into the dish line, Checks, Footer (the same in every option) (+15 more)

### Community 92 - "ops/install.sh"
Cohesion: 0.70
Nodes (4): die(), log(), manifest(), install.sh script

### Community 93 - "HelperService.kt"
Cohesion: 0.08
Nodes (9): BootReceiver, HelperService, Commands, POS print helper (Android), Prerequisites, Release APK, Running the TypeScript conformance suite against an emulator, Staying alive (Task 10, Review Focus 4) (+1 more)

### Community 94 - "printer.ts"
Cohesion: 0.05
Nodes (39): PrintQueueRow, helperClient, setMinHelperVersion(), startHelperProbe(), toBase64(), activeHub(), currentPath(), flushPrintQueue() (+31 more)

### Community 95 - "FirstRunPrompts"
Cohesion: 0.08
Nodes (6): FirstRunPrompts, PromptStore, MainActivity, PreferencesPromptStore, FirstRunPromptsTest, MemoryStore

### Community 96 - "lib.mjs"
Cohesion: 0.11
Nodes (23): db, key(), NUMBER, render(), STRING, ts(), baseEnv(), createTestDb() (+15 more)

### Community 97 - "FakePrinter"
Cohesion: 0.07
Nodes (15): Fault, RawPrinter, SendResult, StatusResult, FakeMode, DROP_AFTER_64, NEVER_READ, OK (+7 more)

### Community 99 - "2026-12-07 — hub"
Cohesion: 0.03
Nodes (81): countEvents(), isJournalEmpty(), restoreFromCloud(), RestoreIntegrityError, RestoreNotEmptyError, RestoreOptions, RestoreResult, verifyTills() (+73 more)

### Community 100 - "seed.ts"
Cohesion: 0.18
Nodes (10): startFakeHelper(), dueForOneAdobo(), largestQuickCash(), pesos(), ringAdoboAndPay(), signInAndOpenShift(), openTill(), test (+2 more)

### Community 101 - "daylight/package.json"
Cohesion: 0.14
Nodes (16): dependencies, @fontsource/bricolage-grotesque@^5, @fontsource/jetbrains-mono@^5, @fontsource/public-sans@^5, description, exports, ./base.css, ./fonts.css (+8 more)

### Community 102 - "set-staff-pin/handler.test.ts"
Cohesion: 0.24
Nodes (6): createHandler(), Deps, Recorded, setup(), checkPin(), PinCheck

### Community 103 - "with"
Cohesion: 0.15
Nodes (13): with, api-level, arch, disable-animations, distribution, gradle-version, if-no-files-found, java-version (+5 more)

### Community 104 - "Print Helper Setup Guide"
Cohesion: 0.17
Nodes (11): Android Install, Download, Linux Install, Managed Chrome Policy (Optional), Print Helper Setup Guide, Printer Statuses, Supported Devices, Till Setup (+3 more)

### Community 105 - "env"
Cohesion: 0.18
Nodes (11): IS_TAG, POS_ANDROID_KEY_ALIAS, POS_ANDROID_KEY_PASSWORD, POS_ANDROID_KEYSTORE_BASE64, POS_ANDROID_KEYSTORE_PASSWORD, POS_HUB_DOMAIN, release, env (+3 more)

### Community 106 - "supabase-admin.ts"
Cohesion: 0.26
Nodes (9): env, { callerRpc, serviceRpc, admin }, env, AdminEnv, clientIp(), createAdminDeps(), randomSecret(), readEnv() (+1 more)

### Community 107 - "jobs"
Cohesion: 0.22
Nodes (8): needs, runs-on, needs, runs-on, jobs, conformance, device-tests, name

### Community 108 - "steps"
Cohesion: 0.42
Nodes (9): steps, steps, steps, steps, if, name, run, uses (+1 more)

### Community 109 - "till/package.json"
Cohesion: 0.09
Nodes (31): devDependencies, eslint-plugin-react-hooks@^5, jsdom@^24, @playwright/test@^1, @pos-base/escpos-transport@workspace:*, @testing-library/dom@^10, @testing-library/jest-dom@^6, @testing-library/react@^16 (+23 more)

### Community 110 - "on"
Cohesion: 0.25
Nodes (8): on, pull_request, push, workflow_dispatch, paths, branches, paths, tags

### Community 111 - "invite-owner/handler.ts"
Cohesion: 0.23
Nodes (5): createHandler(), Deps, RpcResult, setup(), corsHeaders

### Community 112 - "jobs.ts"
Cohesion: 0.15
Nodes (5): clean(), JobStore, safeJson(), Logger, PrintDeps

### Community 113 - "@playwright/test"
Cohesion: 0.15
Nodes (9): audit(), AXE_TAGS, expectDialog(), Small, smallTargets(), supervisorApproves(), @axe-core/playwright@^4, @axe-core/playwright (+1 more)

### Community 114 - "reboot-check.sh script"
Cohesion: 0.50
Nodes (3): hello(), reboot-check.sh script, run-device-tests.sh script

### Community 115 - "run-conformance.sh"
Cohesion: 0.40
Nodes (4): HELPER_HUB_ORIGIN, HELPER_URL, PRINTER_HOST_FOR_HELPER, run-conformance.sh script

### Community 116 - "Print helper conformance suite"
Cohesion: 0.40
Nodes (4): Environment variables, Notes, Print helper conformance suite, Run it

### Community 117 - "build"
Cohesion: 0.40
Nodes (5): defaults, runs-on, run, build, working-directory

### Community 127 - "update.ts"
Cohesion: 0.14
Nodes (11): root, shouldApplyUpdate(), applyWhenSafe(), cartIsEmpty(), dialogIsOpen(), listeners, notify(), startUpdates() (+3 more)

### Community 128 - "_shared/pin.ts"
Cohesion: 0.32
Nodes (8): b64urlDecode(), b64urlEncode(), derive(), hashPin(), parsePinHash(), PIN_HASH_ITERATIONS, PinHashError, verifyPin()

### Community 129 - "serve-till.ts"
Cohesion: 0.15
Nodes (18): HelperInfo, BuildReleaseResult, ReleaseManifest, HelperRouteDeps, registerHelperRoute(), helperInfo(), isValidManifest(), loadReleaseManifest() (+10 more)

### Community 131 - "parsePluCsv.ts"
Cohesion: 0.25
Nodes (6): isBlank(), parseBool(), parsePluCsv(), depts, onFile(), readText()

### Community 132 - "compilerOptions"
Cohesion: 0.25
Nodes (8): compilerOptions, declaration, jsx, lib, module, moduleResolution, noEmit, types

### Community 133 - "compilerOptions"
Cohesion: 0.25
Nodes (7): compilerOptions, lib, noEmit, resolveJsonModule, types, extends, include

### Community 134 - "compilerOptions"
Cohesion: 0.25
Nodes (7): compilerOptions, allowImportingTsExtensions, lib, noEmit, types, extends, include

### Community 136 - "cloud-contract/tsconfig.json"
Cohesion: 0.29
Nodes (6): compilerOptions, lib, noEmit, types, extends, include

### Community 137 - "escpos-transport/tsconfig.json"
Cohesion: 0.29
Nodes (6): compilerOptions, lib, noEmit, types, extends, include

### Community 138 - "helperClient.ts"
Cohesion: 0.16
Nodes (11): compareVersions(), createHelperClient(), post(), probe(), HELLO_TIMEOUT_MS, HELPER_BASE, HELPER_PRINT_TIMEOUT_MS, HELPER_PROBE_EVERY_MS (+3 more)

### Community 139 - "hub/tsconfig.json"
Cohesion: 0.33
Nodes (5): compilerOptions, noEmit, types, extends, include

### Community 140 - "SignIn"
Cohesion: 0.40
Nodes (4): friendly(), SignIn(), onSubmit(), ui()

### Community 141 - "compilerOptions"
Cohesion: 0.29
Nodes (6): compilerOptions, lib, noEmit, types, extends, include

### Community 144 - "Tasks"
Cohesion: 0.15
Nodes (13): Task 11 [sonnet]: Business day and Z gating, Task 14 [sonnet]: Void and refund effects, Task 16 [sonnet]: Z reading, grand total, counters, Task 19 [sonnet]: Sales invoice layout (incl. training), Task 1 [haiku]: Monorepo scaffold, Task 21 [sonnet]: X / Z report layout, Task 2 [haiku]: `packages/core` skeleton + purity guard, Task 4 [sonnet]: Tax settings (+5 more)

### Community 145 - "dependencies"
Cohesion: 0.11
Nodes (18): dependencies, dexie@^4, @pos-base/core@workspace:*, @pos-base/daylight@workspace:*, @pos-base/hub@workspace:*, @pos-base/print-helper@workspace:*, react@^19, react-dom@^19 (+10 more)

### Community 146 - "createPrinter"
Cohesion: 0.11
Nodes (21): HelperKnown, asQueueRow(), createPrinter(), attempt(), buildDoc(), confirmPrinted(), enqueue(), flushQueue() (+13 more)

### Community 147 - "Spec page 72: FO27 Bottle Management, FO28 StockTracking"
Cohesion: 0.29
Nodes (12): Spec page 72: FO27 Bottle Management, FO28 StockTracking, Bottle Management Screen, Customer / Member, Item (PLU) Button, Kept Bottle, FO27 Bottle Management, FO27.1 Bottle Management Function, FO28 StockTracking (+4 more)

### Community 148 - "durability.test.ts"
Cohesion: 0.17
Nodes (7): call(), CHILD, Child, dirs, HUB_DIR, live, pair()

### Community 149 - "FakeHub"
Cohesion: 0.13
Nodes (4): FakeHub, FakeHubOptions, Fixtures, takeHubDown()

### Community 150 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, db:reset, db:start, db:test, db:test:supabase, format, lint (+3 more)

### Community 151 - "system-day.spec.ts"
Cohesion: 0.08
Nodes (11): freePort(), HUB_DIR, sleep(), startSystemHub(), StartSystemHubOptions, SystemHub, RunningHelper, firstPrivateIPv4() (+3 more)

### Community 152 - "make-icons.mjs"
Cohesion: 0.27
Nodes (8): chunk(), crc32(), GREEN, out, pixel(), png(), TABLE, WHITE

### Community 153 - "compilerOptions"
Cohesion: 0.20
Nodes (9): compilerOptions, jsx, lib, module, moduleResolution, noEmit, types, extends (+1 more)

### Community 155 - "scripts"
Cohesion: 0.25
Nodes (8): scripts, build, dev, lint, preview, test, test:e2e, typecheck

### Community 156 - "Dialog"
Cohesion: 0.29
Nodes (6): injectStyles(), px(), root, tokensCssPath, uiCssPath, EXPECTED

### Community 157 - "Release 2 front of house: mock briefs (round 10)"
Cohesion: 0.12
Nodes (15): Option a: bill columns side by side (recommended), Option a: drawn floor map, Option a: unnumbered bill with warnings (recommended), Option b: numbered statement, Option b: one guest at a time, Option b: table tiles by area, with keypad (recommended), Option c: list of open bills, Option c: no printed bill (screen shown instead) (+7 more)

### Community 159 - "add-apk-to-manifest.test.mjs"
Cohesion: 0.27
Nodes (3): addApkToManifest(), APK_FILE, upsertAndroidEntry()

### Community 160 - "Release 1 — `packages/core` + monorepo scaffold Implementation Plan"
Cohesion: 0.17
Nodes (11): Assumptions (follow unless the orchestrator overrides), Compliance rules covered, Decided, Event kinds — mapping of earlier plan names onto core's list, File structure, Global Constraints, Interfaces I provide (canonical shared types), Release 1 — `packages/core` + monorepo scaffold Implementation Plan (+3 more)

### Community 162 - "repair.test.tsx"
Cohesion: 0.02
Nodes (119): App(), Phase, Till(), useSealed(), useSession(), boot(), BootResult, cutoffProvider() (+111 more)

### Community 163 - "helper.conformance.ts"
Cohesion: 0.29
Nodes (8): call(), jobsAfter(), mode(), print(), printBody(), Reply, sleep(), RFC-1918

### Community 164 - "page.ts"
Cohesion: 0.42
Nodes (11): alertRows(), certLine(), downloads(), esc(), manila(), PageOptions, printerRows(), renderStatusPage() (+3 more)

### Community 165 - "retire.spec.ts"
Cohesion: 0.31
Nodes (5): readAll(), tillJournal(), tillOutboxCount(), tillToken(), completeCashSale()

### Community 168 - "HubHooks"
Cohesion: 0.12
Nodes (16): ResolveChoice, 2026-11-28, 2026-12-03, 2026-12-04, 2026-12-05, 2026-12-07 — commit "Map source docs, record decisions and plan release 1", 2026-12-07 — orchestrator (integration review), 2026-12-08 — orchestrator (+8 more)

### Community 169 - "StoreMasterData"
Cohesion: 0.10
Nodes (18): seed(), 2026-12-10 — round 8, Task 15: `packages/cloud-contract` — shared payload schemas `[sonnet]`, Task 8: Master data version and `hub_masterdata()` `[sonnet]`, EV, FIXTURES, ID, finish() (+10 more)

### Community 170 - "pos-base — progress and handoff"
Cohesion: 0.15
Nodes (12): 1. Source documents and the knowledge graph (done 2026-11-28), 2. How we work: the major-build skill, 3. Decisions so far, 4. Release 1 planning (done 2026-12-05), 5. Where we are now — next steps, pos-base — progress and handoff, Re-pairing a revoked till (round 7 #2, done), Retiring a till (round 8 #1, done) (+4 more)

### Community 171 - "src/server.ts"
Cohesion: 0.17
Nodes (16): isHubOrigin(), HelperConfig, Body, closeAfterReply(), createServer(), handle(), readBody(), ReadResult (+8 more)

## Ambiguous Edges - Review These
- `DAT File Export` → `POS Machine`  [AMBIGUOUS]
  docs/manual/permits/Image (12).jpg · relation: references
- `PEZA` → `POS Machine`  [AMBIGUOUS]
  docs/manual/permits/Image (12).jpg · relation: references

## Knowledge Gaps
- **26 isolated node(s):** `HELPER_HUB_ORIGIN`, `HELPER_URL`, `PRINTER_HOST_FOR_HELPER`, `repoRoot`, `RFC-4122` (+21 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1569 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **28 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `2026-12-07 — print helper` connect `src/server.ts` to `FakePrinter`, `JobStoreTest.kt`, `print-helper/test/print.test.ts`, `HubHooks`, `src/server.ts`, `HelperRouter`, `escpos-transport/src/index.ts`, `ServiceLifecycleTest.kt`, `helper.conformance.ts`, `OriginsTest.kt`, `HelperService.kt`, `FirstRunPrompts`?**
  _High betweenness centrality (0.139) - this node is a cross-community bridge._
- **Are the 13 inferred relationships involving `JournalEvent` (e.g. with `2026-12-07` and `2026-12-07 — cloud`) actually correct?**
  _`JournalEvent` has 13 INFERRED edges - model-reasoned connections that need verification._
- **What connects `HELPER_HUB_ORIGIN`, `HELPER_URL`, `PRINTER_HOST_FOR_HELPER` to the rest of the system?**
  _26 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Page 5 - Table of Contents (FO20.8-FO26.5)` be split into smaller, more focused modules?**
  _Cohesion score 0.09855072463768116 - nodes in this community are weakly interconnected._
- **Why does `FakePrinter` connect `FakePrinter` to `src/server.ts`, `PrintApiTest`?**
  _High betweenness centrality (0.047) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `DAT File Export` and `POS Machine`?**
  _Edge tagged AMBIGUOUS (relation: references) - confidence is low._
- **What is the exact relationship between `PEZA` and `POS Machine`?**
  _Edge tagged AMBIGUOUS (relation: references) - confidence is low._