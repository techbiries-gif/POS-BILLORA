import { Navigate, Route, Routes } from 'react-router-dom';
import { NotFound, RequireAuth, RequirePlatformAdmin } from './lib/auth';
import { AcceptInvite } from './routes/AcceptInvite';
import { AppShell } from './routes/AppShell';
import { BusinessPage } from './routes/business/BusinessPage';
import { PrinterForm } from './routes/stores/PrinterForm';
import { StoreForm } from './routes/stores/StoreForm';
import { StoreList } from './routes/stores/StoreList';
import { StoresLayout } from './routes/stores/StoresLayout';
import { TillForm } from './routes/stores/TillForm';
import { DailySales } from './routes/sales/DailySales';
import { SalesLayout } from './routes/sales/SalesLayout';
import { ZHistory } from './routes/sales/ZHistory';
import { StaffForm } from './routes/staff/StaffForm';
import { StaffLayout } from './routes/staff/StaffLayout';
import { StaffList } from './routes/staff/StaffList';
import { SignIn } from './routes/SignIn';
import { AdminLayout } from './routes/admin/AdminLayout';
import { Businesses } from './routes/admin/Businesses';
import { CreateBusiness } from './routes/admin/CreateBusiness';
import { InviteOwner } from './routes/admin/InviteOwner';
import { SupplierSettings } from './routes/admin/SupplierSettings';
import { Departments } from './routes/menu/Departments';
import { ImportPlus } from './routes/menu/ImportPlus';
import { MenuLayout } from './routes/menu/MenuLayout';
import { PluEditor } from './routes/menu/PluEditor';
import { PluList } from './routes/menu/PluList';
import { SalesCategories } from './routes/menu/SalesCategories';
import { TendersAndReasons } from './routes/menu/TendersAndReasons';

export function App() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<Navigate to="/business" replace />} />
          <Route path="/business" element={<BusinessPage />} />
          <Route path="/stores" element={<StoresLayout />}>
            <Route index element={<StoreList />} />
            <Route path="new" element={<StoreForm />} />
            <Route path=":storeId" element={<StoreForm />} />
            <Route path=":storeId/printers/new" element={<PrinterForm />} />
            <Route path=":storeId/printers/:printerId" element={<PrinterForm />} />
            <Route path=":storeId/tills/new" element={<TillForm />} />
            <Route path=":storeId/tills/:tillId" element={<TillForm />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="/menu" element={<MenuLayout />}>
            <Route index element={<PluList />} />
            <Route path="items/new" element={<PluEditor />} />
            <Route path="items/:pluId" element={<PluEditor />} />
            <Route path="departments" element={<Departments />} />
            <Route path="categories" element={<SalesCategories />} />
            <Route path="tenders" element={<TendersAndReasons />} />
            <Route path="import" element={<ImportPlus />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="/staff" element={<StaffLayout />}>
            <Route index element={<StaffList />} />
            <Route path="new" element={<StaffForm />} />
            <Route path=":staffId" element={<StaffForm />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="/sales" element={<SalesLayout />}>
            <Route index element={<DailySales />} />
            <Route path="z" element={<ZHistory />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route element={<RequirePlatformAdmin />}>
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<Navigate to="/admin/businesses" replace />} />
              <Route path="businesses" element={<Businesses />} />
              <Route path="businesses/new" element={<CreateBusiness />} />
              <Route path="businesses/:businessId/invite" element={<InviteOwner />} />
              <Route path="supplier" element={<SupplierSettings />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
