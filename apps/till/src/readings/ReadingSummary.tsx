import type { MasterDataSnapshot, XReading, ZReading } from '../core';
import { Money } from '../ui/Money';
import { dateTimeSeconds } from '../ui/manilaTime';

type Row = [label: string, value: React.ReactNode, strong?: boolean];

const shortTime = dateTimeSeconds;

function Rows({ list }: { list: Row[] }): React.ReactElement {
  return (
    <dl className="readings__rows">
      {list.map(([label, value, strong]) => (
        <div
          key={label}
          className={`readings__row${strong === true ? ' readings__row--total' : ''}`}
        >
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** On-screen summary: every figure is a field of core's reading (no arithmetic). Task 20 reuses it for Z. */
export function ReadingSummary({
  reading,
  master,
  title,
}: {
  reading: XReading | ZReading;
  master: MasterDataSnapshot | null;
  title: string;
}): React.ReactElement {
  const t = reading.totals;
  const no = 'readingNo' in reading ? reading.readingNo : reading.zCounter;
  const tenderName = (id: string, fallback: string): string =>
    master?.tenderTypes.find((x) => x.id === id)?.name ?? fallback;
  return (
    <section aria-label={`${title} summary`} data-testid="reading-summary">
      <Rows
        list={[
          ['Reading no.', <span data-testid="reading-no">{no}</span>],
          ['Business date', reading.businessDate],
          ['From', shortTime(reading.from)],
          ['To', shortTime(reading.to)],
        ]}
      />
      {'zCounter' in reading ? (
        <>
          <h3 className="readings__h3">Counters and grand total</h3>
          <Rows
            list={[
              ['Z counter', <span data-testid="z-counter">{reading.zCounter}</span>],
              ['Reset counter', <span data-testid="reset-counter">{reading.gtResetCounter}</span>],
              ['Old grand total', <Money value={reading.oldGrandTotal} />],
              ['New grand total', <Money value={reading.newGrandTotal} />, true],
            ]}
          />
        </>
      ) : null}
      <h3 className="readings__h3">Sales</h3>
      <Rows
        list={[
          ['Gross sales', <Money value={t.grossSales} />],
          ['VATable sales', <Money value={t.vatableSales} />],
          ['VAT', <Money value={t.vatAmount} />],
          ['VAT-exempt sales', <Money value={t.vatExemptSales} />],
          ['Zero-rated sales', <Money value={t.zeroRatedSales} />],
          ['SC discount', <Money value={t.scDiscount} />],
          ['PWD discount', <Money value={t.pwdDiscount} />],
          ['SC/PWD VAT removed', <Money value={t.scPwdVatRemoved} />],
          ['Service charge', <Money value={t.serviceCharge} />],
          ['Service charge VAT', <Money value={t.serviceChargeVat} />],
          ['Voids', <Money value={t.voidAmount} />],
          ['Refunds', <Money value={t.refundAmount} />],
          ['Net sales', <Money value={t.netSales} />, true],
        ]}
      />
      <h3 className="readings__h3">By tender</h3>
      <Rows
        list={
          t.byTender.length === 0
            ? [['No payments', '-']]
            : t.byTender.map((b): Row => [
                `${tenderName(b.tenderTypeId, b.name)} (${String(b.count)})`,
                <Money value={b.amount} />,
              ])
        }
      />
      <h3 className="readings__h3">Counts</h3>
      <Rows
        list={[
          ['Invoices', t.counts.invoices],
          ['Voided invoices', t.counts.voidedInvoices],
          ['Line voids', t.counts.lineVoids],
          ['Refunds', t.counts.refunds],
          ['Reprints', t.counts.reprints],
          ['Drawer opens', t.counts.drawerOpens],
          ['SC transactions', t.counts.scTxns],
          ['PWD transactions', t.counts.pwdTxns],
        ]}
      />
    </section>
  );
}
