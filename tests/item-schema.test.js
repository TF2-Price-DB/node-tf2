const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { once } = require('node:events');
const http = require('node:http');
const SteamUser = require('steam-user');
const TF2 = require('..');
const Language = require('../language');
const Schema = require('../protobufs/generated/_load');

let server;
let url;
let requests = 0;

before(async () => {
	server = http.createServer((req, res) => {
		requests++;
		if (req.url === '/error') {
			res.writeHead(503).end();
			return;
		}
		res.end('"items_game" { "items" { "1" { "name" "Test item" } } }');
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	url = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

function update(tf2, path = '/') {
	const body = Schema.CMsgUpdateItemSchema.encode({
		item_schema_version: 0x123abc,
		items_game_url: url + path,
	}).finish();
	return tf2._handlers[Language.UpdateItemSchema].call(tf2, body);
}

for (const options of [undefined, {}, { loadItemSchema: true }]) {
	test(`loads schema with options ${JSON.stringify(options)}`, async () => {
		const tf2 = new TF2(new SteamUser(), options);
		let loaded = false;
		tf2.on('itemSchemaLoaded', () => {
			loaded = true;
		});
		await update(tf2);
		assert.equal(tf2.itemSchema.items['1'].name, 'Test item');
		assert.equal(loaded, true);
	});
}

test('opt-out keeps metadata but skips download and parsed schema', async () => {
	const tf2 = new TF2(new SteamUser(), { loadItemSchema: false });
	const metadata = [];
	const completion = [];
	tf2.on('itemSchema', (...args) => metadata.push(args));
	tf2.on('itemSchemaLoaded', () => completion.push('loaded'));
	tf2.on('itemSchemaError', () => completion.push('error'));
	const before = requests;
	await update(tf2);
	await update(tf2);
	assert.equal(requests, before);
	assert.equal(tf2.itemSchema, undefined);
	assert.deepEqual(metadata, [
		['123ABC', url + '/'],
		['123ABC', url + '/'],
	]);
	assert.deepEqual(completion, []);
});

test('opt-out is per instance and leaves GC and broadcast events working', async () => {
	const disabled = new TF2(new SteamUser(), { loadItemSchema: false });
	const normal = new TF2(new SteamUser());
	await update(disabled);
	await update(normal);
	assert.equal(disabled.itemSchema, undefined);
	assert.equal(normal.itemSchema.items['1'].name, 'Test item');

	const connected = once(disabled, 'connectedToGC');
	disabled._steam.emit(
		'receivedFromGC',
		440,
		Language.ClientWelcome,
		Schema.CMsgClientWelcome.encode({ version: 123 }).finish()
	);
	assert.deepEqual(await connected, [123]);
	assert.equal(disabled.haveGCSession, true);

	const broadcast = once(disabled, 'itemBroadcast');
	disabled._steam.emit(
		'receivedFromGC',
		440,
		Language.TFSpecificItemBroadcast,
		Schema.CMsgGCTFSpecificItemBroadcast.encode({
			user_name: 'Trader',
			item_def_index: 1,
			was_destruction: true,
		}).finish()
	);
	assert.deepEqual(await broadcast, [null, 'Trader', true, 1]);
});

test('default loading still reports download errors', async () => {
	const tf2 = new TF2(new SteamUser());
	const error = once(tf2, 'itemSchemaError');
	await update(tf2, '/error');
	assert.match((await error)[0].message, /503/);
	assert.equal(tf2.itemSchema, undefined);
});
