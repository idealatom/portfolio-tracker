import { Decimal } from '../domain/decimal.ts';
import { evmHistoryNetwork } from '../domain/holding-history.ts';
import type { WalletTransferLog } from '../domain/wallet-activity.ts';
import { evmRequest } from './evm-rpc.ts';
import { fetchJson, jsonObject, SourceError, withBudget } from './http.ts';

const uint = /^(0|[1-9]\d{0,77})$/, addressPattern = /^0x[\da-f]{40}$/i, hashPattern = /^0x[\da-f]{64}$/i;
const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const invalid = () => new SourceError('wallet_activity_invalid_response');
const topic = (address:string) => '0x' + address.slice(2).padStart(64,'0');
const pageSize = 12;

/** The older Blockscout index supplies transfer candidates but omits log indexes. Recover each actual log from its Ethereum receipt. */
export async function legacyTransferPage(wallet: string, chainId: string, transport: typeof fetch,
  endBlock: number, page: number, since: string) {
  const network = evmHistoryNetwork(chainId)!;
  const url = new URL('/api',network.explorer);
  url.search = new URLSearchParams({module:'account',action:'tokentx',address:wallet,endblock:String(endBlock),page:String(page),
    offset:String(pageSize),sort:'desc'}).toString();
  const body = jsonObject(await fetchJson(transport,url.href,{source:'wallet_activity',maxBytes:8_000_000,retries:0}),'wallet_activity');
  if (!Array.isArray(body.result) || body.result.length > pageSize || (body.status !== '1' && !(body.status === '0' && body.result.length === 0 && /no .*found/i.test(String(body.message))))) throw invalid();
  const candidates = new Map<string, Omit<WalletTransferLog,'logIndex'>[]>();
  let reachedStart = false, previousBlock = endBlock;
  for (const raw of body.result) {
    const row = jsonObject(raw,'wallet_activity');
    if (![row.contractAddress,row.from,row.to].every(v => typeof v === 'string' && addressPattern.test(v))
      || ![row.hash,row.blockHash].every(v => typeof v === 'string' && hashPattern.test(v)) || typeof row.value !== 'string' || !uint.test(row.value)
      || !uint.test(String(row.blockNumber)) || !uint.test(String(row.timeStamp))) throw invalid();
    const blockNumber = Number(row.blockNumber), stamp = Number(row.timeStamp)*1000;
    if (!Number.isSafeInteger(blockNumber) || blockNumber > previousBlock || !Number.isSafeInteger(stamp) || stamp <= 0 || stamp > Date.now()) throw invalid();
    previousBlock = blockNumber;
    const at = new Date(stamp).toISOString(), from = String(row.from).toLowerCase(), to = String(row.to).toLowerCase();
    if (from !== wallet && to !== wallet) throw invalid();
    if (at < since) { reachedStart=true; continue; }
    if (row.value === '0') continue;
    const txHash = String(row.hash).toLowerCase(), decimals = row.tokenDecimal;
    const scale = typeof decimals === 'string' && /^\d{1,2}$/.test(decimals) && Number(decimals)<=77 ? Number(decimals) : null;
    const record = {chainId,txHash,blockNumber,blockHash:String(row.blockHash).toLowerCase(),at,from,to,tokenId:String(row.contractAddress).toLowerCase(),
      rawQuantity:row.value,quantity:scale === null ? null : new Decimal(row.value).div(new Decimal(10).pow(scale)).toFixed(),
      symbol:typeof row.tokenSymbol === 'string' && row.tokenSymbol.trim() ? row.tokenSymbol.trim().slice(0,40) : 'ERC-20'};
    const group=candidates.get(txHash) ?? [];
    group.push(record); candidates.set(txHash,group);
  }
  const rows = new Map<string,WalletTransferLog>();
  const groups = [...candidates];
  for (let offset=0;offset<groups.length;offset+=4) {
    await Promise.all(groups.slice(offset,offset+4).map(async ([txHash,records]) => {
      const rpc = (endpoint:string,fetchImpl:typeof fetch) => evmRequest(fetchImpl,endpoint,'eth_getTransactionReceipt',[txHash]);
      const result = await rpc(network.archiveRpc,withBudget(transport,3_000)).catch(() =>
        rpc(chainId === '1' ? 'https://ethereum-rpc.publicnode.com' : 'https://optimism-rpc.publicnode.com',transport));
      const receipt=jsonObject(result,'wallet_activity');
      if (receipt.transactionHash !== txHash || receipt.blockHash !== records[0].blockHash || receipt.status !== '0x1'
        || receipt.blockNumber !== '0x'+records[0].blockNumber.toString(16) || !Array.isArray(receipt.logs)) throw invalid();
      for (const record of records) {
        let matched=false;
        for (const raw of receipt.logs) {
          const log=jsonObject(raw,'wallet_activity');
          if (typeof log.address !== 'string' || log.address.toLowerCase() !== record.tokenId || !Array.isArray(log.topics) || log.topics.length !== 3
            || log.topics[0] !== transferTopic || log.topics[1] !== topic(record.from) || log.topics[2] !== topic(record.to)
            || typeof log.data !== 'string' || !hashPattern.test(log.data) || BigInt(log.data).toString() !== record.rawQuantity) continue;
          if (log.removed === true || log.blockHash !== receipt.blockHash || log.transactionHash !== txHash
            || typeof log.logIndex !== 'string' || !/^0x[\da-f]+$/i.test(log.logIndex)) throw invalid();
          const logIndex=Number(BigInt(log.logIndex));
          if (!Number.isSafeInteger(logIndex)) throw invalid();
          rows.set(txHash+':'+logIndex,{...record,logIndex}); matched=true;
        }
        if (!matched) throw invalid();
      }
    }));
  }
  return {rows:[...rows.values()],next:!reachedStart && body.result.length === pageSize ? {legacyPage:page+1,endBlock} : null};
}
