export default function RationingNote({ item }) {
    if (!item.isRationed) return null

    return <small className="rationing-note">Rationed · {item.rationLimit == null ? 'Staff allocation' : `Maximum ${(item.rationLimit / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${item.unit} per booking`}{item.rationNote ? ` · ${item.rationNote}` : ''}</small>
}
