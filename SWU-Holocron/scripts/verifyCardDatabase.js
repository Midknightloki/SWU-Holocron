/**
 * Card Database Verification Script
 *
 * Verifies the Firestore card database integrity:
 * - Checks all sets are present
 * - Validates card counts
 * - Compares with API (optional)
 * - Reports any inconsistencies
 *
 * Usage:
 *   node scripts/verifyCardDatabase.js [--compare-api]
 */

import { SETS } from '../src/cardData.js';
import { LEGACY_SET_CODES } from '../src/setCatalog.js';
import { PLACEHOLDER_FLAG, classifySetCompleteness } from '../src/placeholderCards.js';
import { staleIssue } from './setFreshness.js';
import { initFirestore } from './firebaseAdmin.js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const isNode = typeof process !== 'undefined' && process.versions?.node;
const shouldCompareAPI = process.argv.includes('--compare-api');

let db;

/** Resolved once in main(), then used by every verification pass. */
let setsToVerify = [];

/**
 * Sets to verify: whatever the seeder published, not the fallback list.
 * Legacy buckets (PROMO/OTHER) are excluded -- they are not API sets, so
 * reporting them as "NOT FOUND" every run is noise, not a finding.
 */
async function resolveSetsToVerify(database, appId) {
  try {
    const snap = await database.collection('artifacts')
      .doc(appId)
      .collection('public')
      .doc('data')
      .collection('cardDatabase')
      .doc('sets')
      .get();

    const registry = snap.exists ? snap.data()?.sets : null;
    if (Array.isArray(registry) && registry.length > 0) return registry;
  } catch (error) {
    console.error(`  Could not read set registry: ${error.message}`);
  }
  console.error('  Falling back to the bundled SETS list.');
  return SETS.filter((set) => !LEGACY_SET_CODES.includes(set.code));
}

if (isNode) {
  db = await initFirestore();
}

const { APP_ID: FIREBASE_APP_ID } = await import('../src/firebase.js');
const APP_ID = FIREBASE_APP_ID;
const API_BASE = 'https://api.swu-db.com';

async function verifyFirestoreData() {
  console.log('\n📊 Verifying Firestore Card Database\n');
  console.log('='.repeat(60));

  const issues = [];
  const stats = {
    setsFound: 0,
    setsMissing: 0,
    totalCards: 0
  };

  for (const set of setsToVerify) {
    try {
      const docRef = db.collection('artifacts')
        .doc(APP_ID)
        .collection('public')
        .doc('data')
        .collection('cardDatabase')
        .doc('sets')
        .collection(set.code)
        .doc('data');

      const docSnap = await docRef.get();

      if (!docSnap.exists) {
        console.log(`❌ ${set.code} - NOT FOUND`);
        issues.push(`Set ${set.code} missing from database`);
        stats.setsMissing++;
        continue;
      }

      const data = docSnap.data();
      const cardCount = data.cards?.length || 0;
      const age = Date.now() - (data.lastSync || 0);
      const ageHours = Math.floor(age / 3600000);

      console.log(`✅ ${set.code} - ${cardCount} cards (synced ${ageHours}h ago)`);

      stats.setsFound++;
      stats.totalCards += cardCount;

      // Validate structure
      if (!data.cards || !Array.isArray(data.cards)) {
        issues.push(`${set.code}: cards array missing or invalid`);
      }

      if (!data.dataHash) {
        issues.push(`${set.code}: dataHash missing`);
      }

      const stale = staleIssue(set.code, data);
      if (stale) issues.push(stale);

    } catch (error) {
      console.log(`❌ ${set.code} - ERROR: ${error.message}`);
      issues.push(`${set.code}: ${error.message}`);
      stats.setsMissing++;
    }
  }

  console.log('='.repeat(60));
  console.log(`\nSummary:`);
  console.log(`  Sets found: ${stats.setsFound}/${setsToVerify.length}`);
  console.log(`  Total cards: ${stats.totalCards}`);
  console.log(`  Issues: ${issues.length}`);

  return { stats, issues };
}

async function compareWithAPIData() {
  console.log('\n\n🔄 Comparing with API\n');
  console.log('='.repeat(60));

  const differences = [];

  for (const set of setsToVerify) {
    try {
      // Fetch from Firestore
      const docRef = db.collection('artifacts')
        .doc(APP_ID)
        .collection('public')
        .doc('data')
        .collection('cardDatabase')
        .doc('sets')
        .collection(set.code)
        .doc('data');

      const docSnap = await docRef.get();
      const docData = docSnap.exists ? docSnap.data() : {};
      const storedCards = docData.cards || [];

      if (docData.syncSource === 'starwarsunlimited.com') {
        console.log(`ℹ️  ${set.code} - official-only set (${storedCards.length} cards), skipping swu-db comparison`);
        continue;
      }

      // Placeholders stand in for cards the catalogue lists and no source
      // describes, so they must not be compared against the API -- they would
      // read as a count mismatch, which is the failure this is meant to end.
      const firestoreCards = storedCards.filter((c) => c?.[PLACEHOLDER_FLAG] !== true);
      const placeholderCount = storedCards.length - firestoreCards.length;

      // Fetch from API
      console.log(`Fetching ${set.code} from API...`);
      const response = await fetch(`${API_BASE}/cards/${set.code}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const apiData = await response.json();
      const apiCards = Array.isArray(apiData) ? apiData : (apiData.data || []);

      // Compare real cards against the API
      if (firestoreCards.length !== apiCards.length) {
        differences.push(
          `${set.code}: Count mismatch (Firestore: ${firestoreCards.length}, API: ${apiCards.length})`
        );
        console.log(`⚠️  ${set.code} - Count mismatch (FS: ${firestoreCards.length}, API: ${apiCards.length})`);
      } else {
        console.log(`✅ ${set.code} - Counts match (${apiCards.length} cards)`);
      }

      // Then say where the set stands against the catalogue, which is a
      // different question and not always a problem. A set the catalogue says is
      // short is only a failure when it is released AND not placeheld; an
      // unreleased set is simply unspoiled, and upstream is not ours to fix.
      const completeness = classifySetCompleteness({
        set,
        cards: storedCards,
        catalog: setsToVerify,
      });

      if (completeness.status === 'complete-with-placeholders') {
        console.log(`   ${set.code} - complete with ${completeness.placeholders} placeholder(s) awaiting submission`);
      } else if (completeness.status === 'awaiting-release') {
        console.log(`   ${set.code} - awaiting release, ${completeness.real}/${completeness.expected} revealed`);
      } else if (completeness.status === 'incomplete') {
        differences.push(
          `${set.code}: ${completeness.missing} card(s) in the catalogue are missing and not placeheld`
        );
        console.log(`⚠️  ${set.code} - ${completeness.missing} card(s) unaccounted for`);
      } else if (placeholderCount > 0) {
        console.log(`   ${set.code} - ${placeholderCount} placeholder(s) present`);
      }

      // Sample check: verify first card
      if (firestoreCards.length > 0 && apiCards.length > 0) {
        const fsFirst = firestoreCards[0];
        const apiFirst = apiCards.find(c => c.Number === fsFirst.Number);

        if (!apiFirst) {
          differences.push(`${set.code}: Card ${fsFirst.Number} not found in API`);
        } else if (fsFirst.Name !== apiFirst.Name) {
          differences.push(
            `${set.code}: Card ${fsFirst.Number} name mismatch (FS: "${fsFirst.Name}", API: "${apiFirst.Name}")`
          );
        }
      }

      // Brief delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 1000));

    } catch (error) {
      console.log(`❌ ${set.code} - ERROR: ${error.message}`);
      differences.push(`${set.code}: API comparison failed - ${error.message}`);
    }
  }

  console.log('='.repeat(60));
  console.log(`\nDifferences found: ${differences.length}`);

  return differences;
}

async function verifyMetadata() {
  console.log('\n\n📋 Checking Sync Metadata\n');
  console.log('='.repeat(60));

  try {
    const metadataRef = db.collection('artifacts')
      .doc(APP_ID)
      .collection('public')
      .doc('data')
      .collection('cardDatabase')
      .doc('metadata');

    const metadataSnap = await metadataRef.get();

    if (!metadataSnap.exists) {
      console.log('❌ Metadata document not found');
      return { exists: false };
    }

    const metadata = metadataSnap.data();

    console.log(`Sync Status: ${metadata.syncStatus || 'unknown'}`);
    console.log(`Last Sync: ${metadata.lastFullSync ? new Date(metadata.lastFullSync).toLocaleString() : 'never'}`);
    console.log(`Total Cards: ${metadata.totalCards || 0}`);
    console.log(`Sets: ${Object.keys(metadata.setVersions || {}).join(', ')}`);
    console.log(`Duration: ${metadata.lastDuration ? (metadata.lastDuration / 1000).toFixed(2) + 's' : 'unknown'}`);

    return { exists: true, data: metadata };

  } catch (error) {
    console.log(`❌ Error reading metadata: ${error.message}`);
    return { exists: false, error: error.message };
  }
}

async function main() {
  console.log('\n' + '='.repeat(60));
  console.log('  SWU Holocron - Card Database Verification');
  console.log('='.repeat(60));

  setsToVerify = await resolveSetsToVerify(db, APP_ID);
  console.log(`
Verifying ${setsToVerify.length} sets from the registry`);

  // Verify Firestore data
  const { stats, issues } = await verifyFirestoreData();

  // Check metadata
  await verifyMetadata();

  // Compare with API if requested
  let differences = [];
  if (shouldCompareAPI) {
    differences = await compareWithAPIData();
  }

  // Final report
  console.log('\n\n' + '='.repeat(60));
  console.log('  VERIFICATION REPORT');
  console.log('='.repeat(60));

  console.log(`\n✅ Sets verified: ${stats.setsFound}/${setsToVerify.length}`);
  console.log(`📊 Total cards: ${stats.totalCards}`);

  if (issues.length > 0) {
    console.log(`\n⚠️  Issues found (${issues.length}):`);
    issues.forEach((issue, i) => console.log(`  ${i + 1}. ${issue}`));
  }

  if (shouldCompareAPI && differences.length > 0) {
    console.log(`\n⚠️  API differences (${differences.length}):`);
    differences.forEach((diff, i) => console.log(`  ${i + 1}. ${diff}`));
  }

  if (issues.length === 0 && differences.length === 0) {
    console.log(`\n✅ Database verification passed with no issues!`);
  } else {
    console.log(`\n⚠️  Database verification completed with warnings.`);
  }

  console.log('\n' + '='.repeat(60));

  return {
    success: issues.length === 0 && differences.length === 0,
    issues,
    differences,
    stats
  };
}

// Run if called directly
if (isNode) {
  const scriptPath = fileURLToPath(import.meta.url);
  const execPath = process.argv[1];

  if (scriptPath === execPath || scriptPath.replace(/\\/g, '/') === execPath.replace(/\\/g, '/')) {
    main()
      .then((result) => {
        process.exit(result.success ? 0 : 1);
      })
      .catch(error => {
        console.error('\n❌ Fatal error:', error);
        process.exit(1);
      });
  }
}

export { verifyFirestoreData, compareWithAPIData, verifyMetadata };
