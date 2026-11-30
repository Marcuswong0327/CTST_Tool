import assert from 'node:assert/strict';
import test from 'node:test';

import { runEnrichmentPipeline } from '../Talent-Data-Enrichment/cddEnrichment.js';

const SAMPLE_URL = 'https://www.linkedin.com/in/sample-candidate';

/**
 * @param {object} payload
 */
function fixtureSendMessage(payload) {
    switch (payload.type) {
        case 'fetchApolloDataBulk':
            return Promise.resolve(
                (payload.contacts || []).map((c) => ({
                    contactId: String(c.contactId),
                    person: {
                        first_name: 'Ada',
                        last_name: 'Lovelace',
                        email: 'ada.work@example.com',
                        organization: { name: 'Analytical Co', domain: 'analytical.example' }
                    }
                }))
            );
        case 'fetchContactOutBatch': {
            /** @type {Record<string, string[]>} */
            const profiles = {};
            for (const url of payload.profiles || []) {
                profiles[url] = ['ada.personal@example.com'];
            }
            return Promise.resolve({ profiles });
        }
        case 'fetchLushaPersonBatch': {
            /** @type {Record<string, { personalEmails?: string[], phoneNumbers: { number: string }[] }>} */
            const contacts = {};
            for (const c of payload.contacts || []) {
                contacts[String(c.contactId)] = {
                    personalEmails: ['lusha-only-personal@example.com'],
                    phoneNumbers: [{ number: '+61 400 111 222' }]
                };
            }
            return Promise.resolve({ contacts });
        }
        default:
            return Promise.reject(new Error(`unexpected message type: ${payload.type}`));
    }
}

test('runEnrichmentPipeline: no valid LinkedIn URLs returns empty rows and error status', async () => {
    const statuses = [];
    const { rows, stats } = await runEnrichmentPipeline({
        urlText: 'https://example.com/not-linkedin',
        apolloApiKey: 'apollo',
        lushaApiKey: 'lusha',
        contactOutApiKey: 'contactout',
        deps: {
            sendMessage: async () => {
                throw new Error('sendMessage should not run when there are no rows');
            },
            onStatus: (ev) => statuses.push(ev),
            onProgress: () => {}
        }
    });

    assert.equal(rows.length, 0);
    assert.equal(stats, null);
    assert.ok(statuses.some((s) => s.variant === 'error' && /No valid LinkedIn URL/i.test(s.text)));
});

test('runEnrichmentPipeline: runs Apollo → ContactOut → Lusha and merges row fields', async () => {
    const progress = [];
    const { rows, stats } = await runEnrichmentPipeline({
        urlText: SAMPLE_URL,
        apolloApiKey: 'apollo-key',
        lushaApiKey: 'lusha-key',
        contactOutApiKey: 'co-key',
        deps: {
            sendMessage: fixtureSendMessage,
            onProgress: (ev) => progress.push({ ...ev }),
            persist: async () => {}
        }
    });

    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.linkedinUrl, SAMPLE_URL.replace(/\/$/, ''));
    assert.equal(row.firstName, 'Ada');
    assert.equal(row.lastName, 'Lovelace');
    assert.equal(row.fullName, 'Ada Lovelace');
    assert.equal(row.companyName, 'Analytical Co');
    assert.deepEqual(row.workEmails, ['ada.work@example.com']);
    assert.deepEqual(row.personalEmails, ['ada.personal@example.com']);
    assert.ok(row.phoneNumbers.length >= 1);

    assert.ok(stats);
    assert.equal(stats.total, 1);
    assert.equal(stats.apolloMatched, 1);
    assert.equal(stats.withWorkEmail, 1);
    assert.equal(stats.withPersonalEmail, 1);
    assert.equal(stats.lushaEmailFallbackUsed, 0);
    assert.equal(stats.withPhone, 1);
    assert.ok(progress.some((p) => p.max === 1 && p.value === 1));
});

test('runEnrichmentPipeline: skips Apollo when key omitted; still enriches ContactOut and Lusha', async () => {
    const { rows, stats } = await runEnrichmentPipeline({
        urlText: SAMPLE_URL,
        apolloApiKey: '',
        lushaApiKey: 'lusha-key',
        contactOutApiKey: 'co-key',
        deps: { sendMessage: fixtureSendMessage }
    });

    assert.equal(rows.length, 1);
    assert.equal(rows[0].firstName, '');
    assert.deepEqual(rows[0].personalEmails, ['ada.personal@example.com']);
    assert.ok(stats);
    assert.equal(stats.apolloMatched, 0);
    assert.equal(stats.withWorkEmail, 0);
    assert.equal(stats.withPersonalEmail, 1);
});

test('runEnrichmentPipeline: does not copy Lusha personal email when ContactOut has none', async () => {
    /** @type {typeof fixtureSendMessage} */
    const sendNoContactOutPersonal = async (payload) => {
        if (payload.type === 'fetchContactOutBatch') {
            return Promise.resolve({ profiles: {} });
        }
        return fixtureSendMessage(payload);
    };

    const { rows, stats } = await runEnrichmentPipeline({
        urlText: SAMPLE_URL,
        apolloApiKey: '',
        lushaApiKey: 'lusha-key',
        contactOutApiKey: 'co-key',
        deps: { sendMessage: sendNoContactOutPersonal }
    });

    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].personalEmails, []);
    assert.ok(rows[0].phoneNumbers.length >= 1);
    assert.ok(stats);
    assert.equal(stats.withPersonalEmail, 0);
    assert.equal(stats.lushaEmailFallbackUsed, 0);
});

test('runEnrichmentPipeline: calls persist and downloadCsv when provided', async () => {
    let persisted = /** @type {null | { rows: unknown[], stats: unknown }} */ (null);
    let downloadCalls = 0;

    await runEnrichmentPipeline({
        urlText: SAMPLE_URL,
        apolloApiKey: '',
        lushaApiKey: 'lusha-key',
        contactOutApiKey: 'co-key',
        deps: {
            sendMessage: fixtureSendMessage,
            persist: async (rows, stats) => {
                persisted = { rows, stats };
            },
            downloadCsv: () => {
                downloadCalls += 1;
            }
        }
    });

    assert.ok(persisted);
    assert.equal(persisted.rows.length, 1);
    assert.equal(downloadCalls, 1);
});
