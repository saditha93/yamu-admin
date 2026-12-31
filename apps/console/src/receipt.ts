// The legacy cashRecordedAt field dates every fare receipt, including digital rides.
type FareRecord={
  paymentMethod?:'cash'|'wallet'|'card'|'lankaqr';
  paymentStatus?:'paid'|'failed'|'pending'|'refunded'|null;
  cashRecordedAt:string|null;
  status:string;
};
export function receiptState(trip:FareRecord){
  if(trip.status!=='completed'||!trip.cashRecordedAt||!trip.paymentMethod)return 'unconfirmed';
  if(trip.paymentMethod==='cash')return 'cash';
  return trip.paymentStatus??'pending';
}
