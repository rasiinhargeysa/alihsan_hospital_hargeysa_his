import frappe
from collections import Counter, defaultdict
from frappe.utils import cint, flt, get_first_day, getdate, nowdate

# ---------------------------------------------------------------------------
# EDIT THIS BLOCK to match your site: doctype, doctor field, date field.
# ---------------------------------------------------------------------------
CFG = {
    # OPD = Que (one token = one OPD patient)
    "queue": {"dt": "Que", "doc": "practitioner", "date": "date", "status": "status",
              "follow": "follow_up", "invoice": "sales_invoice"},
    "ipd": {"dt": "Inpatient Record", "doc": "primary_practitioner", "date": "scheduled_date"},
    "procedure": {"dt": "Clinical Procedure", "doc": "practitioner", "date": "start_date"},
    "invoice": {"dt": "Sales Invoice", "doc": "ref_practitioner", "date": "posting_date"},
    # Lab Result: "tables" = child tables that hold the test rows.
    # Set "tables": [] to count one test per Lab Result instead.
    "lab": {"dt": "Lab Result", "doc": "practitioner", "date": "date",
            "tables": ["normal_test_items", "descriptive_test_items"]},
    # OT Form: custom doctype - CHANGE name and fields if they differ
    "ot": {"dt": "OT Form", "doc": "practitioner", "date": "date"},
    # Radiology: "table" = child table of attachments
    "radiology": {"dt": "Radiology", "doc": "practitioner", "date": "date", "table": "attachments"},
}
WEEK = ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]


def _get(key, more, f, docs, extra=None):
    """Fetch rows of one doctype, limited to the selected doctors and date range."""
    c = CFG[key]
    if not docs or not frappe.db.exists("DocType", c["dt"]):
        return []
    fields = [f"{c['doc']} as doctor", f"{c['date']} as date"] + more
    filters = [[c["doc"], "in", docs], [c["date"], "between", [f.from_date, f.to_date]]] + (extra or [])
    return frappe.get_all(c["dt"], filters=filters, fields=fields, limit_page_length=0)


def _resolve(key):
    """For doctypes whose field names are uncertain: use the configured fields if they
    exist, otherwise try common alternatives. Returns False (and warns) if none match."""
    c = CFG[key]
    if not frappe.db.exists("DocType", c["dt"]):
        return False
    meta = frappe.get_meta(c["dt"])
    guesses = {
        "doc": ["practitioner", "doctor", "surgeon", "primary_surgeon",
                "healthcare_practitioner", "consultant", "physician"],
        "date": ["date", "operation_date", "surgery_date", "ot_date", "posting_date",
                 "start_date", "scheduled_date", "creation"],
    }
    for k, options in guesses.items():
        found = next((n for n in [c[k]] + options if meta.has_field(n) or n == "creation"), None)
        if not found:
            frappe.msgprint(f"{c['dt']}: set the '{k}' field name in CFG['{key}'].", indicator="orange")
            return False
        c[k] = found
    return True


@frappe.whitelist()
def get_dashboard_data(filters=None):
    f = frappe._dict(frappe.parse_json(filters) or {})
    f.from_date = f.get("from_date") or get_first_day(nowdate())
    f.to_date = f.get("to_date") or nowdate()

    pf = {}
    if f.get("doctor"):
        pf["name"] = f.doctor
    if f.get("department"):
        pf["department"] = f.department
    plist = frappe.get_all("Healthcare Practitioner", filters=pf, fields=["name", "practitioner_name", "department"])
    docs = [p.name for p in plist]
    S = {
        p.name: frappe._dict(
            doctor=p.practitioner_name or p.name, department=p.department or "",
            opd=0, ipd=0, procedures=0, radiology=0, lab=0, followups=0, income=0,
        )
        for p in plist
    }

    trend = defaultdict(lambda: [0, 0])
    weekday = defaultdict(int)
    qc = CFG["queue"]

    # OPD = Que records (cancelled and refunded entries are not patients seen)
    queue = _get("queue", [f"{qc['status']} as qstatus", f"{qc['follow']} as follow", f"{qc['invoice']} as inv"],
                 f, docs, [["docstatus", "!=", 2], [qc["status"], "not in", ["Canceled", "Refunded"]]])
    for q in queue:
        d = getdate(q.date)
        S[q.doctor].opd += 1
        S[q.doctor].followups += cint(q.follow)
        trend[d.strftime("%Y-%m")][0] += 1
        weekday[d.strftime("%a")] += 1
    closed = sum(1 for q in queue if q.qstatus == "Closed")
    opened = sum(1 for q in queue if q.qstatus == "Open")

    # IPD = inpatient records
    ipd_rows = _get("ipd", ["status"], f, docs)
    for r in ipd_rows:
        S[r.doctor].ipd += 1
        trend[getdate(r.date).strftime("%Y-%m")][1] += 1
    admitted = sum(1 for r in ipd_rows if r.status == "Admitted")
    discharged = sum(1 for r in ipd_rows if r.status == "Discharged")

    for r in _get("procedure", [], f, docs, [["docstatus", "!=", 2]]):
        S[r.doctor].procedures += 1

    # Income: OPD = invoices linked from Que, IPD = invoices with an inpatient record
    inv_filter = [["docstatus", "=", 1]] + ([["company", "=", f.company]] if f.get("company") else [])
    que_inv = {q.inv: q.doctor for q in queue if q.inv}
    opd_invs = frappe.get_all(
        "Sales Invoice", filters=[["name", "in", list(que_inv)]] + inv_filter,
        fields=["name", "grand_total", "outstanding_amount"], limit_page_length=0,
    ) if que_inv else []
    opd_income = 0
    for i in opd_invs:
        S[que_inv[i.name]].income += flt(i.grand_total)
        opd_income += flt(i.grand_total)

    ic = CFG["invoice"]
    meta = frappe.get_meta("Sales Invoice")
    ipd_invs = []
    if meta.has_field(ic["doc"]) and meta.has_field("inpatient_record"):
        ipd_invs = _get("invoice", ["name", "grand_total", "outstanding_amount"], f, docs,
                        inv_filter + [["inpatient_record", "is", "set"]])
    ipd_income = 0
    for i in ipd_invs:
        S[i.doctor].income += flt(i.grand_total)
        ipd_income += flt(i.grand_total)

    all_invs = opd_invs + ipd_invs
    billed = opd_income + ipd_income
    balance = sum(flt(i.outstanding_amount) for i in all_invs)
    names = list({i.name for i in all_invs})
    source = frappe.db.sql(
        """select coalesce(it.item_group, 'Other') as grp, sum(it.net_amount) as amt
           from `tabSales Invoice Item` it where it.parent in %(n)s group by it.item_group order by amt desc""",
        {"n": names}, as_dict=True,
    ) if names else []

    # Lab Result: count of results (patients) and of tests (child table rows)
    lc = CFG["lab"]
    labs = _get("lab", ["name", "patient"], f, docs, [["docstatus", "!=", 2]])
    per = Counter()
    lab_meta = frappe.get_meta(lc["dt"])
    for t in lc["tables"]:
        fld = lab_meta.get_field(t)
        if labs and fld:
            for r in frappe.get_all(
                fld.options,
                filters={"parent": ["in", [l.name for l in labs]], "parenttype": lc["dt"], "parentfield": t},
                fields=["parent"], limit_page_length=0,
            ):
                per[r.parent] += 1
    tests = 0
    for l in labs:
        n = per[l.name] or 1  # a result with no rows still counts as 1
        S[l.doctor].lab += n
        tests += n

    # Radiology: orders and attachments (child table rows)
    rc = CFG["radiology"]
    rads = _get("radiology", ["name"], f, docs, [["docstatus", "!=", 2]])
    for r in rads:
        S[r.doctor].radiology += 1
    rad_fld = frappe.get_meta(rc["dt"]).get_field(rc["table"])
    images = frappe.db.count(
        rad_fld.options,
        {"parent": ["in", [r.name for r in rads]], "parenttype": rc["dt"], "parentfield": rc["table"]},
    ) if rads and rad_fld else 0

    # OT Form: total operations in the period
    ot_rows = _get("ot", [], f, docs, [["docstatus", "!=", 2]]) if _resolve("ot") else []

    # Doctor sales: same logic as the "Doctor Sales" script report
    # (invoices grouped by ref_practitioner, split by income account; Cash = paid, Credit = outstanding)
    ds_invs = _get("invoice", ["name", "base_net_total", "base_total_taxes_and_charges",
                               "paid_amount", "outstanding_amount"], f, docs, inv_filter
                   ) if meta.has_field(ic["doc"]) else []
    inv_doc = {i.name: i.doctor for i in ds_invs}
    acc_rows = frappe.db.sql(
        """select parent, income_account, sum(base_net_amount) as amt
           from `tabSales Invoice Item` where parent in %(n)s group by parent, income_account""",
        {"n": list(inv_doc)}, as_dict=True,
    ) if inv_doc else []
    ds = {}
    for i in ds_invs:
        r = ds.setdefault(i.doctor, {"acc": defaultdict(float), "net": 0, "tax": 0, "cash": 0, "credit": 0})
        r["net"] += flt(i.base_net_total)
        r["tax"] += flt(i.base_total_taxes_and_charges)
        r["cash"] += flt(i.paid_amount)
        r["credit"] += flt(i.outstanding_amount)
    for a in acc_rows:
        ds[inv_doc[a.parent]]["acc"][a.income_account or "Other"] += flt(a.amt)
    ds_accounts = sorted({k for r in ds.values() for k in r["acc"]})
    ds_rows = [
        [S[d].doctor] + [r["acc"].get(a, 0) for a in ds_accounts] + [r["net"], r["tax"], r["cash"], r["credit"]]
        for d, r in sorted(ds.items(), key=lambda x: x[1]["net"], reverse=True)
    ]
    ds_totals = ["Total"] + [sum(row[k] for row in ds_rows) for k in range(1, len(ds_accounts) + 5)] if ds_rows else []

    opd = sum(s.opd for s in S.values())
    ipd = sum(s.ipd for s in S.values())
    fu = sum(s.followups for s in S.values())

    table = sorted(S.values(), key=lambda x: x.income, reverse=True)

    months = sorted(trend)
    return {
        "kpis": [
            ["Total OPD patients", opd, "", 0],
            ["Total IPD admissions", ipd, "ipd", 0],
            ["Currently admitted", admitted, "ipd", 0],
            ["Discharged", discharged, "ipd", 0],
            ["New patients", opd - fu, "", 0],
            ["Follow-up patients", fu, "", 0],
            ["Radiology orders", len(rads), "ipd", 0],
            ["Lab tests ordered", tests, "ipd", 0],
            ["Total OT", len(ot_rows), "ipd", 0],
        ],
        "trend": {
            "labels": [getdate(m + "-01").strftime("%b %Y") for m in months],
            "opd": [trend[m][0] for m in months],
            "ipd": [trend[m][1] for m in months],
        },
        "source": {"labels": [s.grp for s in source], "values": [flt(s.amt) for s in source]},
        "status": {"labels": ["Closed", "Open"], "values": [closed, opened]},
        "top": {"labels": [t.doctor for t in table[:5]], "values": [t.income for t in table[:5]]},
        "weekday": {"labels": WEEK, "values": [weekday[w] for w in WEEK]},
        "table": table,
        "doctor_sales": {
            "columns": ["Doctor"] + ds_accounts + ["Net Total", "Tax", "Cash", "Credit"],
            "rows": ds_rows,
            "totals": ds_totals,
        },
        "summaries": [
            {"title": "Queue", "items": [
                ["Total tokens", len(queue), 0], ["Open", opened, 0], ["Closed", closed, 0]]},
            {"title": "Inpatient Record", "items": [
                ["Records", len(ipd_rows), 0], ["Admitted", admitted, 0], ["Discharged", discharged, 0]]},
            {"title": "Radiology", "items": [["Radiology orders", len(rads), 0], ["Attachments", images, 0]]},
            {"title": "Lab Result", "items": [
                # ["Patients", len({l.patient for l in labs}), 0], ["Tests", tests, 0]]},
        ],
    }