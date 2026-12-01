import { homeForRole } from './roles.js'

export function loginDestination(role, from) {
    // Accept only known local student destinations, never arbitrary redirect URLs.
    if (role === 'student' && typeof from === 'string'
        && (/^\/student\/requests\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(from)
            || ['/student/home', '/student/requests', '/student/booking', '/inventory/students'].includes(from))) {
        return from
    }

    if (['admin', 'lab_aid'].includes(role) && typeof from === 'string'
        && /^\/inventory\/admin\?request=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(from)) {
        return from
    }

    return homeForRole(role)
}
