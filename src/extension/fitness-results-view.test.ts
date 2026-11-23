/*
	Copyright 2026 VimpelCom PJSC

	Licensed under the Apache License, Version 2.0 (the "License");
	you may not use this file except in compliance with the License.
	You may obtain a copy of the License at

		http://www.apache.org/licenses/LICENSE-2.0

	Unless required by applicable law or agreed to in writing, software
	distributed under the License is distributed on an "AS IS" BASIS,
	WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
	See the License for the specific language governing permissions and
	limitations under the License.
*/

import { describe, it, expect } from 'vitest';
import { renderFitnessResults, type FitnessResult } from './fitness-results-view';

const result = (response: any): FitnessResult => ({ alias: 'alias', response });

describe('fitness results rendering', () => {
    it('shows the check name after its code', () => {
        const html = renderFitnessResults(result({
            results: {
                'FF-001': { success: true, name: 'Databases are encrypted', check_result: { is_check: true } }
            }
        }));

        expect(html).toContain('<span class="code">FF-001</span><span class="name"> — Databases are encrypted</span>');
    });

    it('shows the code alone when a check has no name', () => {
        const html = renderFitnessResults(result({
            results: {
                'FF-002': { success: true, check_result: { is_check: true } }
            }
        }));

        expect(html).toContain('<span class="code">FF-002</span>');
        expect(html).not.toContain('class="name"');
    });

    it('shows no separator when the name is empty', () => {
        const html = renderFitnessResults(result({
            results: {
                'FF-005': { success: true, name: '', check_result: { is_check: true } },
                'FF-006': { success: true, name: '   ', check_result: { is_check: true } }
            },
            skipped: [{ code: 'FF-007', name: '', reason: 'no data' }]
        }));

        expect(html).toContain('<span class="code">FF-005</span>');
        expect(html).toContain('<span class="code">FF-006</span>');
        expect(html).toContain('<span class="code">FF-007</span>');
        expect(html).not.toContain('class="name"');
        expect(html).not.toContain(' — ');
    });

    it('shows the name of a check that did not run', () => {
        const html = renderFitnessResults(result({
            results: {},
            skipped: [{ code: 'FF-003', name: 'Services are monitored', reason: 'no data' }]
        }));

        expect(html).toContain('<span class="code">FF-003</span><span class="name"> — Services are monitored</span>');
        expect(html).toContain('no data');
    });

    it('escapes the name', () => {
        const html = renderFitnessResults(result({
            results: {
                'FF-004': { success: true, name: '<img src=x onerror="alert(1)">', check_result: { is_check: true } }
            }
        }));

        expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
        expect(html).not.toContain('<img');
    });

    it('shows the NFR list before the check results', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [{ code: 'NFR-001', name: 'Availability', version: 2 }],
            response: { results: { 'FF-001': { success: true, check_result: { is_check: true } } } }
        });

        expect(html).toContain('<span class="code">NFR-001</span><span class="name"> — Availability</span>');
        expect(html).toContain('<span class="badge">v2</span>');
        expect(html.indexOf('<summary>NFR')).toBeGreaterThan(-1);
        expect(html.indexOf('<summary>NFR')).toBeLessThan(html.indexOf('<summary>Passed'));
    });

    it('hides an empty or missing NFR list', () => {
        expect(renderFitnessResults(result({ results: {} }))).not.toContain('<summary>NFR');
        expect(renderFitnessResults({ alias: 'alias', nfr: [], response: { results: {} } })).not.toContain('<summary>NFR');
    });

    it('escapes the NFR name and description', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [{ code: 'NFR-002', name: '<b>Name</b>', description: '<script>alert(1)</script>' }],
            response: { results: {} }
        });

        expect(html).toContain('&lt;b&gt;Name&lt;/b&gt;');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).not.toContain('<script>');
    });

    it('lists the suggested patterns once with the requirements they cover', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [
                {
                    code: 'NFR-001',
                    patterns: [
                        { id: 10, code: 'PATTERN-1', name: 'Load Balancer' },
                        { id: 11, code: 'PATTERN-2', name: 'Replication' }
                    ]
                },
                { code: 'NFR-002', patterns: [{ id: 11, code: 'PATTERN-2', name: 'Replication' }] }
            ],
            response: { results: { 'FF-001': { success: true, check_result: { is_check: true } } } }
        });

        expect(html).toContain('<summary>Suggested patterns <span class="count">2</span>');
        expect(html.match(/PATTERN-2/g)).toHaveLength(1);
        expect(html).toContain('NFR: NFR-001, NFR-002');
        expect(html.indexOf('<summary>NFR')).toBeLessThan(html.indexOf('<summary>Suggested patterns'));
        expect(html.indexOf('<summary>Suggested patterns')).toBeLessThan(html.indexOf('<summary>Passed'));
    });

    it('marks an anti-pattern', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [{ code: 'NFR-003', patterns: [{ code: 'PATTERN-3', name: 'Shared database', isAntiPattern: true }] }],
            response: { results: {} }
        });

        expect(html).toContain('<span class="badge">anti-pattern</span>');
    });

    it('hides the suggested patterns when no requirement has one', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [{ code: 'NFR-004' }, { code: 'NFR-005', patterns: [] }],
            response: { results: {} }
        });

        expect(html).not.toContain('Suggested patterns');
    });

    it('escapes the pattern name and description', () => {
        const html = renderFitnessResults({
            alias: 'alias',
            nfr: [{
                code: 'NFR-006',
                patterns: [{ code: 'PATTERN-6', name: '<b>Name</b>', description: '<script>alert(1)</script>' }]
            }],
            response: { results: {} }
        });

        expect(html).toContain('&lt;b&gt;Name&lt;/b&gt;');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).not.toContain('<script>');
    });
});
