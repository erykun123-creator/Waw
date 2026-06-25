import { Keypair, Connection, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getOrCreateAssociatedTokenAccount, createTransferInstruction } from "@solana/spl-token";
import nacl from "tweetnacl";
import fs from "fs";
import path from "path";

const BASE = "https://pokequest.app";
const RPC = "https://brana-lm6eut-fast-mainnet.helius-rpc.com";
const QUEST_MINT = new PublicKey("Et3nNiuGyhQxwVW3W8pLTvsMXcSKiyogHrNjdr4wpoke");
const MIN_QUEST = 10_000;
const QUEST_DECIMALS = 6;

const AUTH_MSG = (addr: string, ts: number) =>
  `Pokédex Quest — connexion\nadresse: ${addr}\nhorodatage: ${ts}`;

const ZONES: Record<string, { name: string; unlockDex: number }> = {
  route1: { name: "Route 1", unlockDex: 0 },
  foret: { name: "Viridian Forest", unlockDex: 5 },
  grotte: { name: "Dark Cave", unlockDex: 10 },
  mont: { name: "Mt. Silver", unlockDex: 20 },
  abysse: { name: "Lavender Tower", unlockDex: 50 },
};

let _conn: Connection | null = null;
function getConn() { return _conn || (_conn = new Connection(RPC, "confirmed")); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

function loadWallets(dir: string): Keypair[] {
  const files = fs.readdirSync(dir).filter(f => f.endsWith(".json"));
  console.log(`Ditemukan ${files.length} wallet`);
  return files.map(f => {
    const seed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8"));
    return Keypair.fromSecretKey(Uint8Array.from(seed));
  });
}

async function getQuestBalance(addr: string) {
  try {
    const ata = await getAssociatedTokenAddress(QUEST_MINT, new PublicKey(addr));
    return (await getConn().getTokenAccountBalance(ata)).value.uiAmount ?? 0;
  } catch { return 0; }
}

async function getSolBalance(addr: string) {
  try { return (await getConn().getBalance(new PublicKey(addr))) / 1e9; } catch { return 0; }
}

async function transferQuest(from: Keypair, toAddr: string, amount: number) {
  console.log(`  TRANSFER ${amount.toLocaleString()} $QUEST ke ${toAddr.slice(0, 12)}...`);
  try {
    const conn = getConn();
    const to = new PublicKey(toAddr);
    const fromAta = await getAssociatedTokenAddress(QUEST_MINT, from.publicKey);
    const toAtaInfo = await getOrCreateAssociatedTokenAccount(conn, from, QUEST_MINT, to);
    const tx = new Transaction().add(
      createTransferInstruction(fromAta, toAtaInfo.address, from.publicKey, amount * 10 ** QUEST_DECIMALS)
    );
    const sig = await conn.sendTransaction(tx, [from], { skipPreflight: false });
    await conn.confirmTransaction(sig, "confirmed");
    console.log(`  TRANSFER OK`);
    return true;
  } catch (e: any) {
    console.log(`  TRANSFER GAGAL: ${e.message?.slice(0, 120)}`);
    return false;
  }
}

async function auth(keypair: Keypair) {
  const addr = keypair.publicKey.toBase58();
  const ts = Date.now();
  const msgBytes = new TextEncoder().encode(AUTH_MSG(addr, ts));
  const sigB64 = Buffer.from(nacl.sign.detached(msgBytes, keypair.secretKey)).toString("base64");
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: addr, ts, signature: sigB64 }),
  });
  if (!res.ok) { const t = await res.text(); console.log(`  AUTH GAGAL (${res.status}): ${t.slice(0, 100)}`); return null; }
  const data: any = await res.json();
  if (!data.token) { console.log("  AUTH GAGAL: server gak ngasih token"); return null; }
  console.log(`  AUTH OK`);
  return data.token;
}

async function getProfile(addr: string) {
  const res = await fetch(`${BASE}/api/profile?address=${encodeURIComponent(addr)}`);
  if (!res.ok) { console.log(`  PROFILE GAGAL: ${res.status}`); return null; }
  return (await res.json()).profile;
}

async function huntZone(token: string, zoneId: string) {
  const res = await fetch(`${BASE}/api/hunt/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ zoneId }),
  });
  if (!res.ok) { const t = await res.text(); console.log(`  ${zoneId}: ${t.slice(0, 120)}`); return null; }
  await sleep(1500 + Math.random() * 1500);
  const res2 = await fetch(`${BASE}/api/hunt`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ zoneId, paid: false }),
  });
  if (!res2.ok) { const t = await res2.text(); console.log(`  HUNT ${zoneId} GAGAL: ${t.slice(0, 120)}`); return null; }
  const data: any = await res2.json();
  console.log(`  ${zoneId}: #${data.id} ${data.tier}${data.shiny ? "✨" : ""} value=${data.value}${data.isNew ? " NEW!" : ""}`);
  return data;
}

async function listPokemon(token: string, pokemonId: number, shiny: boolean, price: number) {
  const res = await fetch(`${BASE}/api/market/list`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ pokemonId, shiny, price }),
  });
  if (!res.ok) { const t = await res.text(); console.log(`  LIST GAGAL: ${t.slice(0, 80)}`); return false; }
  console.log(`  LISTED @ ${price} $QUEST`);
  return true;
}

async function processWallet(keypair: Keypair) {
  const addr = keypair.publicKey.toBase58();
  console.log(`\n>> ${addr.slice(0, 16)}...`);

  const [quest, sol] = await Promise.all([getQuestBalance(addr), getSolBalance(addr)]);
  console.log(`   Balance: ${quest.toLocaleString()} $QUEST | ${sol} SOL`);

  if (quest < MIN_QUEST) {
    console.log(`   GAK BISA: $QUEST < ${MIN_QUEST.toLocaleString()}`);
    return { ok: false, reason: "no-quest" };
  }
  if (sol < 0.003) {
    console.log(`   GAK BISA: SOL terlalu dikit buat biaya transfer`);
    return { ok: false, reason: "no-sol" };
  }

  const token = await auth(keypair);
  if (!token) return { ok: false, reason: "auth-fail" };

  const profile = await getProfile(addr);
  if (!profile) return { ok: false, reason: "no-profile" };

  const registered = profile.registered?.length ?? 0;
  const lastHunt: Record<string, string> = profile.lastHunt ?? {};
  const now = Date.now();

  let huntCount = 0;
  for (const [zoneId, zone] of Object.entries(ZONES)) {
    if (registered < zone.unlockDex) continue;
    const lastTime = lastHunt[zoneId] ? new Date(lastHunt[zoneId]).getTime() : 0;
    if (now - lastTime < 86400000) continue;
    const result = await huntZone(token, zoneId);
    if (!result?.id) continue;
    huntCount++;
    await sleep(1500);
    if (result.value > 0) {
      await listPokemon(token, result.id, result.shiny ?? false, Math.round(result.value * 0.8));
    }
    await sleep(1500);
  }

  if (huntCount === 0) console.log(`   Semua zone masih cooldown`);
  return { ok: true };
}

async function main() {
  const walletDir = process.argv[2];
  if (!walletDir) {
    console.log("PokeQuest Bot — Funding Chain");
    console.log("==============================");
    console.log(`Cara: npx tsx bot.ts <folder-wallet>`);
    console.log(`Contoh: npx tsx bot.ts C:\\Users\\anoye\\ksol`);
    process.exit(1);
  }

  if (!fs.existsSync(walletDir)) { console.error("Folder gak ditemukan:", walletDir); process.exit(1); }

  const wallets = loadWallets(walletDir);
  if (wallets.length === 0) { console.log("Tidak ada file .json di folder tersebut"); process.exit(1); }

  // Cari wallet yang pegang 10k $QUEST
  let startIdx = -1;
  console.log(`\nCek balance semua wallet...`);
  for (let i = 0; i < wallets.length; i++) {
    const bal = await getQuestBalance(wallets[i].publicKey.toBase58());
    console.log(`  #${i + 1} ${wallets[i].publicKey.toBase58().slice(0, 16)}... ${bal.toLocaleString()} $QUEST`);
    if (bal >= MIN_QUEST && startIdx === -1) {
      startIdx = i;
      console.log(`    ↑ PUNYA ${MIN_QUEST.toLocaleString()} $QUEST — mulai dari sini`);
    }
  }

  if (startIdx === -1) {
    console.log(`\nTidak ada wallet yang punya ${MIN_QUEST.toLocaleString()} $QUEST.`);
    console.log(`Isi manual satu wallet dulu, baru jalanin ulang.`);
    process.exit(1);
  }

  console.log(`\nMulai chain dari wallet #${startIdx + 1}, total ${wallets.length} wallet\n`);

  let successCount = 0;
  for (let round = 0; round < wallets.length; round++) {
    const idx = (startIdx + round) % wallets.length;
    const kp = wallets[idx];
    const addr = kp.publicKey.toBase58();

    console.log(`\n--- #${idx + 1}/${wallets.length} ---`);

    const result = await processWallet(kp);
    if (!result.ok) {
      if (result.reason === "no-quest" && round > 0) {
        // Maybe the transfer to this wallet failed or hasn't arrived yet
        console.log(`   Wallet #${idx + 1} gak punya $QUEST. Chain berhenti.`);
      }
      if (result.reason === "no-quest" && round === 0) {
        // Shouldn't happen since we found it, but just in case
        console.log(`   Wallet #${idx + 1} kehilangan $QUEST-nya.`);
      }
      break;
    }

    successCount++;

    // Transfer ke wallet berikutnya
    if (wallets.length > 1) {
      const nextIdx = (idx + 1) % wallets.length;
      const nextAddr = wallets[nextIdx].publicKey.toBase58();
      const nextBal = await getQuestBalance(nextAddr);

      if (nextBal >= MIN_QUEST) {
        console.log(`   Wallet #${nextIdx + 1} udah punya ${MIN_QUEST.toLocaleString()} $QUEST, gak perlu transfer`);
      } else {
        const ok = await transferQuest(kp, nextAddr, MIN_QUEST);
        if (!ok) {
          console.log(`   CHAIN BERHENTI: transfer ke wallet #${nextIdx + 1} gagal`);
          break;
        }
      }
    }

    await sleep(2000);
  }

  console.log(`\nSELESAI! ${successCount}/${wallets.length} wallet berhasil diproses.`);

  // Cek siapa yang pegang 10k $QUEST sekarang
  for (let i = 0; i < wallets.length; i++) {
    const bal = await getQuestBalance(wallets[i].publicKey.toBase58());
    if (bal >= MIN_QUEST) {
      console.log(`10k $QUEST sekarang di wallet #${i + 1} (${wallets[i].publicKey.toBase58().slice(0, 12)}...)`);
      console.log(`Besok jalanin lagi: npx tsx bot.ts ${walletDir}`);
      break;
    }
  }
}

main().catch(console.error);
