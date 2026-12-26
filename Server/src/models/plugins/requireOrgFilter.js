export const GUARDED_OPS = [
	'find', 'findOne', 'countDocuments', 'estimatedDocumentCount', 'distinct',
	'updateOne', 'updateMany', 'replaceOne',
	'deleteOne', 'deleteMany',
	'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
];
// These read other companies' rows, or write outside the query, from inside a pipeline.
const BARRED_STAGES = ['$lookup', '$unionWith', '$graphLookup', '$out', '$merge'];

// A value, $eq or $in. Something like { $ne: null } matches every company.
const namesCompany = (filter) => filter?.orgId !== undefined && filter.orgId !== null
	&& Object.keys(filter.orgId).every((key) => !key.startsWith('$') || key === '$eq' || key === '$in');

const refuse = (model, operation, detail) => new Error(`Tenant query without orgId: ${model}.${operation}${detail}`);

// For populate: the ids come from a document that was already read with its orgId.
export const fromParent = (path, select) => ({ path, select, options: { skipOrgFilter: true } });

// Every query on a tenant model must name orgId. The only bypass is skipOrgFilter: true.
export default function requireOrgFilter(schema) {
	schema.pre(GUARDED_OPS, { query: true, document: false }, function guardQuery() {
		if (this.getOptions().skipOrgFilter) return;
		const filter = this.getFilter() || {};
		// Field names only: the values can be personal data and this message is logged.
		if (!namesCompany(filter)) throw refuse(this.model.modelName, this.op, `(${Object.keys(filter).join(', ')})`);
	});

	schema.pre('aggregate', function guardAggregate() {
		if (this.options.skipOrgFilter) return;
		const stages = this.pipeline();
		// Searched as text so that a stage nested in $facet is found too.
		const text = JSON.stringify(stages);
		const barred = BARRED_STAGES.find((name) => text.includes(`"${name}":`));
		if (barred) throw new Error(`${barred} is not allowed on tenant data: ${this.model().modelName}.aggregate`);
		if (!namesCompany(stages[0]?.$match)) throw refuse(this.model().modelName, 'aggregate', ' (the first stage must match orgId)');
	});

	// Mongoose 9 passes no next(): a pre hook refuses by throwing.
	schema.pre('bulkWrite', function guardBulkWrite(operations, options) {
		if (options?.skipOrgFilter) return;
		const unscoped = operations.find((operation) => {
			const [kind, body] = Object.entries(operation)[0];
			return !namesCompany(kind === 'insertOne' ? body.document : body.filter);
		});
		if (unscoped) throw refuse(this.modelName, 'bulkWrite', `(${Object.keys(unscoped)[0]})`);
	});
}
