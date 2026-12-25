function getId(value) {
	if (!value) return null;
	if (typeof value === 'string') return value;
	if (typeof value === 'object') {
		if (value.id && typeof value.id === 'string') return value.id;
		if (value._id) return value._id.toString();
		if (typeof value.toString === 'function') {
			const str = value.toString();
			if (str !== '[object Object]') return str;
		}
	}
	return String(value);
}

export function toUserDto(user) {
	if (!user) return null;
	// If user is an unpopulated ObjectId reference or object lacking name/username, return null defensively
	if (!user.name && !user.username) return null;
	const id = getId(user);
	const name = user.name || user.username;
	return {
		id,
		name: user.accountStatus === 'deactivated' ? `${name} (deactivated)` : name,
		username: user.username,
		avatar: user.avatar || undefined,
		bio: user.bio || undefined,
		presence: user.presence || 'offline',
		lastSeen: user.lastSeen || null,
		isVerified: Boolean(user.isVerified),
		...(user.loginId ? { loginId: user.loginId } : {}),
	};
}

// The signed-in user's own account (auth endpoints only; never broadcast with messages).
export function toAccountDto(user) {
	const dto = toUserDto(user);
	if (!dto) return null;
	return {
		...dto,
		email: user.email || null,
		orgRole: user.orgRole,
		departmentIds: (user.departmentIds || []).map((id) => id.toString()),
		accountStatus: user.accountStatus,
		mustChangePassword: Boolean(user.mustChangePassword),
		lastLoginAt: user.lastLoginAt || null,
		createdAt: user.createdAt || null,
	};
}

export function toRealtimeUserDto(user) {
	const dto = toUserDto(user);
	if (!dto) return null;
	return { id: dto.id, name: dto.name, avatar: dto.avatar, presence: dto.presence, ...(dto.loginId ? { loginId: dto.loginId } : {}) };
}
