import { Link } from 'react-router'

import departmentMark from '../student/booking/assets/department-mark.png'

export default function HeaderBrand({ to = '/inventory' }) {
    return (
        <Link className="page-navigation-brand" to={to}>
            <span className="page-navigation-mark" aria-hidden="true">
                <img className="page-navigation-mark-circle" src="/images/header/logo-circle.svg" alt="" />
                <img className="page-navigation-logo" src={departmentMark} width="56" height="56" alt="" />
            </span>
            <span>Lab Equipment System</span>
        </Link>
    )
}
