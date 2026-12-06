import {expect,it} from 'vitest';
import {legacyTransferPage} from '../../src/lib/server/wallet-activity-legacy.ts';

it('recovers log indexes from Ethereum receipts when the index returns several identical transfers without log indexes',async () => {
  const from='0x'+'a'.repeat(40),to='0x'+'b'.repeat(40),contract='0x'+'c'.repeat(40);
  const tx='0x'+'4'.repeat(64), block='0x'+'5'.repeat(64), when=Math.floor(Date.now()/1000)-60;
  const candidate={from,to,contractAddress:contract,hash:tx,blockHash:block,blockNumber:'80',timeStamp:String(when),value:'50000000',tokenSymbol:'WBTC',tokenDecimal:'8'};
  const log={address:contract,blockHash:block,transactionHash:tx,removed:false,topics:[
    '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    '0x'+from.slice(2).padStart(64,'0'),'0x'+to.slice(2).padStart(64,'0')],data:'0x'+(50000000).toString(16).padStart(64,'0')};
  let receiptCalls=0;
  const transport:typeof fetch=async(url,init)=>{
    if (!init?.method) {
      const index=new URL(String(url));
      expect(index.searchParams.get('endblock')).toBe('80');
      expect(index.searchParams.get('address')).toBe(from);
      return Response.json({status:'1',result:[candidate,candidate,{...candidate,value:'0'}]});
    }
    expect(JSON.parse(String(init.body))).toMatchObject({method:'eth_getTransactionReceipt',params:[tx]});
    receiptCalls++;
    return Response.json({id:1,jsonrpc:'2.0',result:{status:'0x1',transactionHash:tx,blockHash:block,blockNumber:'0x50',
      logs:[{...log,logIndex:'0x4'},{...log,logIndex:'0x8'}]}});
  };
  const read=()=>legacyTransferPage(from,'1',transport,80,1,new Date(0).toISOString());
  expect((await read()).rows).toMatchObject([{logIndex:4,quantity:'0.5'},{logIndex:8,quantity:'0.5'}]);
  expect(receiptCalls).toBe(1);
  log.removed=true;
  await expect(read()).rejects.toThrow('wallet_activity_invalid_response');
});
