import { toUserDto } from './user.mapper.js';

function toPerson(user) {
	const dto = toUserDto(user);
	return dto && { id: dto.id, name: dto.name, avatar: dto.avatar };
}

const toRelated = (decision) => (decision ? { id: decision._id.toString(), statement: decision.statement } : null);

// decidedBy wrote the message, confirmedBy marked it as a decision. Show them as two different things.
export function toDecisionDto(decision, { replaces, replacedBy }) {
	return {
		id: decision._id.toString(),
		groupId: decision.group.toString(),
		statement: decision.statement,
		status: decision.status,
		messageId: decision.message.toString(),
		decidedBy: toPerson(decision.decidedBy),
		decidedAt: decision.decidedAt,
		confirmedBy: toPerson(decision.confirmedBy),
		confirmedAt: decision.createdAt,
		changedAt: decision.updatedAt, // when it was confirmed, replaced or withdrawn
		replaces: toRelated(replaces),
		replacedBy: toRelated(replacedBy),
		withdrawnBy: toPerson(decision.withdrawnBy),
		withdrawnAt: decision.withdrawnAt ?? null,
		withdrawReason: decision.withdrawReason ?? null,
	};
}
