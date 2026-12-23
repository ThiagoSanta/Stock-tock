import React, { lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppLayout } from '@/layouts/AppLayout';
import { AuthProvider, useAuth } from '@/utils/security/AuthContext';
import { UserRoleProvider, useUserRole } from '@/utils/security/UserRoleContext';
import type { RolePermissions } from '@/core/domain/security/types';
import { ThemeProvider } from '@/utils/theme/ThemeContext';
import { LoginPage } from '@/pages/LoginPage';

// Code-splitting por ruta con React.lazy para carga inicial ultrarrápida
const DashboardPage = lazy(() =>
  import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const ProductsPage = lazy(() =>
  import('@/pages/ProductsPage').then((m) => ({ default: m.ProductsPage }))
);
const InventoryPage = lazy(() =>
  import('@/pages/InventoryPage').then((m) => ({ default: m.InventoryPage }))
);
const OrdersPage = lazy(() =>
  import('@/pages/OrdersPage').then((m) => ({ default: m.OrdersPage }))
);
const SalesPage = lazy(() =>
  import('@/pages/SalesPage').then((m) => ({ default: m.SalesPage }))
);
const PurchasesPage = lazy(() =>
  import('@/pages/PurchasesPage').then((m) => ({ default: m.PurchasesPage }))
);
const ContactsPage = lazy(() =>
  import('@/pages/ContactsPage').then((m) => ({ default: m.ContactsPage }))
);
const AlertsPage = lazy(() =>
  import('@/pages/AlertsPage').then((m) => ({ default: m.AlertsPage }))
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

function RequirePermission({
  permission,
  children,
}: {
  permission: keyof RolePermissions;
  children: React.ReactNode;
}) {
  const { permissions } = useUserRole();
  if (!permissions[permission]) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function AuthGate() {
  const { user, membership, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="w-6 h-6 border-2 border-zinc-900 dark:border-zinc-100 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // En modo local siempre hay membresía (empresa desde SQLite)
  if (!membership) {
    return <LoginPage />;
  }

  return (
    <UserRoleProvider>
      <Routes>
        <Route path="/" element={<AppLayout />}>
          <Route index element={<DashboardPage />} />
          <Route path="productos" element={<ProductsPage />} />
          <Route path="inventario" element={<InventoryPage />} />
          <Route path="pedidos" element={<OrdersPage />} />
          <Route
            path="ventas"
            element={
              <RequirePermission permission="canMakeSales">
                <SalesPage />
              </RequirePermission>
            }
          />
          <Route
            path="compras"
            element={
              <RequirePermission permission="canAccessPurchases">
                <PurchasesPage />
              </RequirePermission>
            }
          />
          <Route path="contactos" element={<ContactsPage />} />
          <Route path="alertas" element={<AlertsPage />} />
          <Route
            path="configuracion"
            element={
              <RequirePermission permission="canAccessSettings">
                <SettingsPage />
              </RequirePermission>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </UserRoleProvider>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Error inesperado' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-6 font-sans">
          <div className="max-w-md w-full rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-6 text-center space-y-3 shadow-lg">
            <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              Ocurrió un error al iniciar la vista
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold cursor-pointer"
            >
              Recargar aplicación
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <AppErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <AuthGate />
        </AuthProvider>
      </ThemeProvider>
    </AppErrorBoundary>
  );
}

export default App;
