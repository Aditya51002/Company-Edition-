const GUARDED_OPS = [
	'find', 'findOne', 'countDocuments',
	'updateOne', 'updateMany', 'replaceOne',
	'deleteOne', 'deleteMany',
	'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
];

// Mongoose populate runs Model.find({ _id: { $in: ids } }) with ids taken from an already org-scoped parent document.
function isPopulateLookup(filter) {
	const keys = Object.keys(filter);
	return keys.length === 1 && keys[0] === '_id' && filter._id && typeof filter._id === 'object' && Array.isArray(filter._id.$in);
}

// Dev/test guard: every query on a tenant model must name orgId. Bypass only with .setOptions({ skipOrgFilter: true }).
export default function requireOrgFilter(schema) {
	if (process.env.NODE_ENV === 'production') return;
	schema.pre(GUARDED_OPS, { query: true, document: false }, function guardOrgFilter() {
		if (this.getOptions().skipOrgFilter) return;
		const filter = this.getFilter() || {};
		if (Object.hasOwn(filter, 'orgId') || isPopulateLookup(filter)) return;
		throw new Error(`Tenant query without orgId: ${this.model.modelName}.${this.op}(${JSON.stringify(filter)})`);
	});
}
