// CHANGE "hospital_custom.hospital_custom" to your_app.your_module
const API = "his.his.page.doctor_dashboard.doctor_dashboard.get_dashboard_data";

frappe.pages['doctor_dashboard'].on_page_load = function(wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: "Doctor Performance Dashboard",
		single_column: true,
	});
	new DoctorDashboard(page);
};

class DoctorDashboard {
	constructor(page) {
		this.page = page;
		this.make_style();
		this.make_filters();
		this.page.set_primary_action(__("Refresh"), () => this.refresh(), "refresh");
		this.$body = $('<div class="dd"></div>').appendTo(page.main);
		this.refresh();
	}

	make_filters() {
		const add = (fieldname, label, fieldtype, options, def) =>
			this.page.add_field({ fieldname, label, fieldtype, options, default: def, change: () => this.refresh() });
		this.f = {
			doctor: add("doctor", "Doctor", "Link", "Healthcare Practitioner"),
			department: add("department", "Department", "Link", "Medical Department"),
			from_date: add("from_date", "From", "Date", "", frappe.datetime.month_start()),
			to_date: add("to_date", "To", "Date", "", frappe.datetime.get_today()),
			company: add("company", "Company", "Link", "Company", frappe.defaults.get_default("company")),
		};
	}

	refresh() {
		const filters = {};
		Object.keys(this.f).forEach((k) => (filters[k] = this.f[k].get_value()));
		frappe.call({
			method: API,
			args: { filters },
			freeze: true,
			callback: (r) => r.message && this.render(r.message),
		});
	}

	money(v) {
		return format_currency(v || 0);
	}

	val(v, cur) {
		return cur ? this.money(v) : (v || 0).toLocaleString();
	}

	render(d) {
		const kpis = d.kpis
			.map((k) => `<div class="dd-kpi ${k[2]}"><small>${__(k[0])}</small><b>${this.val(k[1], k[3])}</b></div>`)
			.join("");

		const sums = d.summaries
			.map(
				(s) => `<div class="dd-card"><h4>${__(s.title)} ${__("summary")}</h4><div class="dd-kpis" style="margin:0">` +
					s.items.map((i) => `<div class="dd-kpi"><small>${__(i[0])}</small><b>${this.val(i[1], i[2])}</b></div>`).join("") +
					`</div></div>`
			)
			.join("");

		const rows = d.table
			.map(
				(t, i) => `<tr><td>${frappe.utils.escape_html(t.doctor)}</td><td>${frappe.utils.escape_html(t.department)}</td>
				<td>${t.opd}</td><td>${t.ipd}</td><td>${t.procedures}</td><td>${t.radiology}</td><td>${t.lab}</td><td>${t.followups}</td>
				<td class="${i === 0 ? "dd-top" : ""}">${this.money(t.income)}</td></tr>`
			)
			.join("") || `<tr><td colspan="9">${__("No doctors match these filters.")}</td></tr>`;

		const ds = d.doctor_sales;
		const dsHead = ds.columns.map((c) => `<th>${frappe.utils.escape_html(__(c))}</th>`).join("");
		const dsRow = (r, cls) => `<tr class="${cls || ""}">` + r.map((v, i) =>
			i === 0 ? `<td>${frappe.utils.escape_html(v)}</td>` : `<td>${this.money(v)}</td>`).join("") + `</tr>`;
		const dsBody = ds.rows.length
			? ds.rows.map((r) => dsRow(r)).join("") + dsRow(ds.totals, "dd-total")
			: `<tr><td colspan="${ds.columns.length}">${__("No sales for this period.")}</td></tr>`;

		this.$body.html(`
			<div class="dd-kpis">${kpis}</div>
			<div class="dd-grid">
				<div class="dd-card"><h4>${__("OPD vs IPD trend")}</h4><div id="dd-trend"></div></div>
				<div class="dd-card"><h4>${__("Income by source")}</h4><div id="dd-source"></div></div>
			</div>
			<div class="dd-grid">
				<div class="dd-card"><h4>${__("Queue status")}</h4><div id="dd-status"></div></div>
				<div class="dd-card"><h4>${__("Top doctors by income")}</h4><div id="dd-top"></div></div>
				<div class="dd-card"><h4>${__("Patient load by weekday")}</h4><div id="dd-week"></div></div>
			</div>
			<div class="dd-card" style="margin-bottom:16px"><h4>${__("Doctor performance report")}</h4>
				<div class="dd-scroll"><table class="dd-table"><thead><tr>
					<th>${__("Doctor")}</th><th>${__("Department")}</th><th>OPD</th><th>IPD</th><th>${__("Procedures")}</th>
					<th>${__("Radiology")}</th><th>${__("Lab")}</th><th>${__("Follow-ups")}</th><th>${__("Total income")}</th>
				</tr></thead><tbody>${rows}</tbody></table></div></div>
			<div class="dd-card" style="margin-bottom:16px"><h4>${__("Doctor sales")}</h4>
				<div class="dd-scroll"><table class="dd-table dd-sales"><thead><tr>${dsHead}</tr></thead>
				<tbody>${dsBody}</tbody></table></div></div>
			<div class="dd-grid">${sums}</div>`);

		this.chart("#dd-trend", "line", d.trend.labels, [
			{ name: "OPD", values: d.trend.opd },
			{ name: "IPD", values: d.trend.ipd },
		], ["#0f7b7b", "#2f5fa7"]);
		this.chart("#dd-source", "pie", d.source.labels, [{ values: d.source.values }]);
		this.chart("#dd-status", "donut", d.status.labels, [{ values: d.status.values }], ["#2e8b57", "#2f5fa7"]);
		this.chart("#dd-top", "bar", d.top.labels, [{ name: "Income", values: d.top.values }], ["#0f7b7b"]);
		this.chart("#dd-week", "bar", d.weekday.labels, [{ name: "Patients", values: d.weekday.values }], ["#2f5fa7"]);
	}

	chart(sel, type, labels, datasets, colors) {
		if (!labels.length) {
			$(sel).html(`<p class="text-muted">${__("No data for this period.")}</p>`);
			return;
		}
		new frappe.Chart(sel, {
			type,
			height: 220,
			data: { labels, datasets },
			colors: colors || ["#0f7b7b", "#2f5fa7", "#c98a00", "#2e8b57", "#b4425a"],
			axisOptions: { xIsSeries: type === "line" },
			lineOptions: { regionFill: 0, hideDots: 0 },
		});
	}

	make_style() {
		frappe.dom.set_style(`
		.dd-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin:16px 0 20px}
		.dd-kpi{background:var(--card-bg);border:1px solid var(--border-color);border-left:4px solid #0f7b7b;border-radius:8px;padding:12px 14px}
		.dd-kpi.inc{border-left-color:#c98a00}.dd-kpi.ipd{border-left-color:#2f5fa7}
		.dd-kpi small{display:block;color:var(--text-muted)}
		.dd-kpi b{display:block;font-size:24px;margin-top:2px}
		.dd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px;margin-bottom:16px}
		.dd-card{background:var(--card-bg);border:1px solid var(--border-color);border-radius:10px;padding:16px;min-width:0}
		.dd-card h4{margin:0 0 12px;font-size:15px}
		.dd-scroll{overflow-x:auto}
		.dd-table{width:100%;border-collapse:collapse;min-width:700px}
		.dd-table th,.dd-table td{padding:9px 10px;border-bottom:1px solid var(--border-color);text-align:right;white-space:nowrap}
		.dd-table th:nth-child(-n+2),.dd-table td:nth-child(-n+2){text-align:left}
		.dd-table th{color:var(--text-muted);font-weight:600}
		.dd-top{color:#2e8b57;font-weight:600}
		.dd-sales th:nth-child(2),.dd-sales td:nth-child(2){text-align:right}
		.dd-total td{font-weight:700;border-top:2px solid var(--border-color)}
		`);
	}
}