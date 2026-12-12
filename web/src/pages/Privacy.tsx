import { Link } from 'react-router-dom';

export function Privacy() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 text-sm leading-6 text-slate-700">
      <Link to="/" className="text-xs text-slate-500 underline">← Back</Link>
      <h1 className="mt-3 text-xl font-semibold text-slate-900">Privacy notice</h1>
      <p className="mt-1 text-xs text-slate-500">Plain-language summary. This notice has not been reviewed by a lawyer; it does not claim compliance with any specific law.</p>

      <h2 className="mt-6 font-semibold text-slate-900">What we collect and why</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><b>Exporter account:</b> your name, business email, phone, business name, address, and optionally IEC and GSTIN – to identify your business to the Customs Broker you invite.</li>
        <li><b>Shipment details and documents</b> (invoices, packing lists, certificates) – so that your Customs Broker can prepare customs filings. These are private business records.</li>
        <li><b>Customs Broker contact</b> (name, licence number, email, optional mobile) – to send them a one-time invitation and a sign-in code.</li>
        <li><b>Activity history</b> – who did what and when on each shipment, so that both sides have a reliable record.</li>
      </ul>

      <h2 className="mt-6 font-semibold text-slate-900">Who can see it</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Users of your exporter account.</li>
        <li>The Customs Broker you invite – only for that one shipment, only the documents you mark as shared, and only until you revoke access or the invitation expires.</li>
        <li>We do not sell data and we do not share it with Customs or any government system. This platform is not connected to ICEGATE.</li>
      </ul>

      <h2 className="mt-6 font-semibold text-slate-900">How documents are protected</h2>
      <p className="mt-2">Files are stored privately. Every download is checked against your permissions and uses a link that expires after a few minutes. Malware scanning is only performed when the operator has configured a scanner; otherwise files are marked “not scanned”.</p>

      <h2 className="mt-6 font-semibold text-slate-900">Customs Broker registry</h2>
      <p className="mt-2">Broker lookups use an imported snapshot of notices that Customs publishes publicly. Results are not a live government verification.</p>

      <h2 className="mt-6 font-semibold text-slate-900">Retention and deletion</h2>
      <p className="mt-2">Shipment history is kept so that you have an audit trail. To request a copy or deletion of your account data, contact the operator of this service. Records that must be kept for an ongoing shipment or a legal obligation may be retained until they are no longer needed.</p>
    </div>
  );
}
