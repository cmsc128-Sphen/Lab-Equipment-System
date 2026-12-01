import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import AuthProvider from './auth/AuthProvider.jsx'

import LoginPage from './auth/LoginPage.jsx'

import RegisterPage from './auth/RegisterPage.jsx'

import ForgotPasswordPage from './auth/ForgotPasswordPage.jsx'

import ResetPasswordPage from './auth/ResetPasswordPage.jsx'

import RequireAuth from './auth/RequireAuth.jsx'

import { useAuth } from './auth/AuthContext.js'

import { homeForRole } from './auth/roles.js'

import AdminDashboard from './admin/AdminDashboard.jsx'

import AdminInventoryRoute from './admin/AdminInventoryRoute.jsx'

import PageNavigation from './components/PageNavigation.jsx'

import StaffDeferredPage from './components/StaffDeferredPage.jsx'

import StudentBookingRoute from './student/booking/StudentBookingRoute.jsx'
import StudentEditRoute from './student/booking/StudentEditRoute.jsx'

import StudentHome from './student/home/StudentHome.jsx'

import StudentRequests from './student/home/StudentRequests.jsx'

import InventoryPage from './student/inventory/InventoryPage.jsx'

import './App.css'

function AccountHome() {
    const { profile } = useAuth()

    return <Navigate to={homeForRole(profile.role)} replace />
}

function StudentInventoryRoute() {
    const { profile } = useAuth()

    return (
        <div className="student-inventory-page">
            <InventoryPage key={profile.id} />
        </div>
    )
}

function StudentHomeRoute() {
    const { profile } = useAuth()

    return <StudentHome key={profile.id} profile={profile} />
}

export function AppRoutes() {
    return (
        <>
            <PageNavigation />
            <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route element={<RequireAuth />}>
                    <Route path="/" element={<AccountHome />} />
                    <Route path="/inventory" element={<AccountHome />} />
                    <Route element={<RequireAuth roles={['student']} />}>
                        <Route path="/student/home" element={<StudentHomeRoute />} />
                        <Route path="/inventory/students" element={<StudentInventoryRoute />} />
                        <Route path="/student/booking" element={<StudentBookingRoute />} />
                        <Route path="/student/requests" element={<StudentRequests />} />
                        <Route path="/student/requests/:requestId" element={<StudentRequests />} />
                        <Route path="/student/requests/:requestId/edit" element={<StudentEditRoute />} />
                    </Route>
                    <Route element={<RequireAuth roles={['lab_aid', 'admin']} />}>
                        <Route path="/inventory/admin" element={
                            <div className="admin-page"><AdminDashboard /></div>
                        } />
                        <Route path="/admin/bookings" element={<Navigate to="/inventory/admin" replace />} />
                        <Route path="/inventory/admin/items" element={<AdminInventoryRoute />} />
                        <Route path="/staff/inventory" element={<Navigate to="/inventory/admin/items" replace />} />
                        <Route path="/staff/returns" element={
                            <StaffDeferredPage
                                title="Returns"
                                task="S4-26–S4-32"
                                description="Staff return intake, inspection, and stock reconciliation are not available yet."
                            />
                        } />
                        <Route path="/staff/records" element={
                            <StaffDeferredPage
                                title="Records"
                                task="S4-33"
                                description="Searchable staff booking and return history is not available yet."
                            />
                        } />
                    </Route>
                </Route>
                <Route path="*" element={
                    <main className="missing-page">
                        <h1>Page not found</h1>
                        <p>Choose a page from the navigation above.</p>
                    </main>
                } />
            </Routes>
        </>
    )
}

function App() {
    return (
        <AuthProvider>
            <BrowserRouter>
                <AppRoutes />
            </BrowserRouter>
        </AuthProvider>
    )
}

export default App
