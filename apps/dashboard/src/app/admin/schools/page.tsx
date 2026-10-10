"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Field, Load, Select, Table } from "../../../ui/ui";

export default function Schools() {
  const schools = useAsync(() => api.admin.schools(), []);
  const requests = useAsync(() => api.admin.licenceRequests(), []);
  const licences = useAsync(() => api.admin.licences(), []);
  const invoices = useAsync(() => api.admin.invoices(), []);
  const [name, setName] = useState("");
  const [state, setState] = useState("");
  const [adminSchool, setAdminSchool] = useState("");
  const [adminNick, setAdminNick] = useState("");
  const [adminPhone, setAdminPhone] = useState("");
  const [licenceSchool, setLicenceSchool] = useState("");
  const [seats, setSeats] = useState("50");
  const [start, setStart] = useState("2026-09-01");
  const [end, setEnd] = useState("2027-08-31");
  const [markId, setMarkId] = useState("");
  const [markRef, setMarkRef] = useState("");

  const create = useAction(async () => {
    await api.admin.createSchool({ name: name.trim(), state: state.trim() || undefined, listed: true });
    setName("");
    await schools.reload();
  });
  const admin = useAction(async () => {
    await api.admin.createSchoolAdmin(adminSchool, { nickname: adminNick.trim(), phone: adminPhone.trim() });
    setAdminNick("");
    setAdminPhone("");
  });
  const licence = useAction(async () => {
    await api.admin.createLicence({
      schoolId: licenceSchool,
      seats: Number(seats),
      cycle: "year",
      periodStart: start,
      periodEnd: end,
      pilotWaiver: Number(seats) < 50,
    });
    await Promise.all([licences.reload(), invoices.reload()]);
  });
  const paid = useAction(async () => {
    await api.admin.markInvoicePaid(markId.trim(), { method: "bank_transfer", reference: markRef.trim() || undefined });
    setMarkId("");
    await invoices.reload();
  });

  return (
    <div className="stack">
      <Load state={requests}>
        {(list) => {
          const rows: Doc[] = Array.isArray(list) ? list : [];
          return (
            <Card title="Licence requests">
              {rows.length === 0 ? (
                <p className="muted">No open requests from the public form.</p>
              ) : (
                <Table
                  headers={["School", "Contact", "Phone", "Email", "Students", "Status"]}
                  rows={rows.map((r) => [r.school_name, r.contact_name, r.contact_phone ?? "—", r.contact_email ?? "—", r.estimated_students ?? "—", r.status])}
                />
              )}
            </Card>
          );
        }}
      </Load>
      <Card title="Create a school">
        <Field label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Field label="State" value={state} onChange={(e) => setState(e.currentTarget.value)} />
        {create.error ? <Banner kind="error" text={create.error} /> : null}
        <Button onClick={() => void create.run()} busy={create.busy} disabled={name.trim().length < 2}>
          Create
        </Button>
      </Card>
      <Load state={schools}>
        {(list) => {
          const rows: Doc[] = Array.isArray(list) ? list : [];
          return (
            <>
              <Card title="Schools">
                <Table headers={["Name", "State", "Status"]} rows={rows.map((s) => [s.name, s.state ?? "—", s.status])} />
              </Card>
              <Card title="Create a school admin (they sign in with OTP)">
                <Select label="School" value={adminSchool} onChange={(e) => setAdminSchool(e.currentTarget.value)}>
                  <option value="">Choose…</option>
                  {rows.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
                <Field label="Nickname" value={adminNick} onChange={(e) => setAdminNick(e.currentTarget.value)} />
                <Field label="Phone" value={adminPhone} onChange={(e) => setAdminPhone(e.currentTarget.value)} />
                {admin.error ? <Banner kind="error" text={admin.error} /> : null}
                <Button onClick={() => void admin.run()} busy={admin.busy} disabled={!adminSchool || adminNick.length < 3}>
                  Create admin
                </Button>
              </Card>
              <Card title="Create a licence">
                <p className="muted">Minimum 50 seats unless you tick a pilot (the API records a waiver when seats are under 50).</p>
                <Select label="School" value={licenceSchool} onChange={(e) => setLicenceSchool(e.currentTarget.value)}>
                  <option value="">Choose…</option>
                  {rows.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
                <Field label="Seats" value={seats} onChange={(e) => setSeats(e.currentTarget.value)} />
                <Field label="Period start" value={start} onChange={(e) => setStart(e.currentTarget.value)} />
                <Field label="Period end" value={end} onChange={(e) => setEnd(e.currentTarget.value)} />
                {licence.error ? <Banner kind="error" text={licence.error} /> : null}
                <Button onClick={() => void licence.run()} busy={licence.busy} disabled={!licenceSchool}>
                  Create licence and invoice
                </Button>
              </Card>
            </>
          );
        }}
      </Load>
      <Load state={licences}>
        {(list) => {
          const rows: Doc[] = Array.isArray(list) ? list : (list as { licences?: Doc[] }).licences ?? [];
          return (
            <Card title="Licences">
              <Table headers={["School", "Seats", "Status"]} rows={rows.map((l) => [l.schoolName ?? l.school_id ?? l.schoolId, l.seats ?? l.seatsPurchased, l.status])} />
            </Card>
          );
        }}
      </Load>
      <Card title="Mark an invoice paid (bank transfer)">
        <Field label="Invoice id" value={markId} onChange={(e) => setMarkId(e.currentTarget.value)} />
        <Field label="Bank reference" value={markRef} onChange={(e) => setMarkRef(e.currentTarget.value)} />
        {paid.error ? <Banner kind="error" text={paid.error} /> : null}
        <Button onClick={() => void paid.run()} busy={paid.busy} disabled={markId.length < 8}>
          Mark paid
        </Button>
      </Card>
      <Load state={invoices}>
        {(list) => {
          const rows: Doc[] = Array.isArray(list) ? list : (list as { invoices?: Doc[] }).invoices ?? [];
          return (
            <Card title="Invoices">
              <Table headers={["Id", "Amount", "Status"]} rows={rows.map((i) => [i.id, i.amountKobo ?? i.amount_kobo, i.status])} />
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
