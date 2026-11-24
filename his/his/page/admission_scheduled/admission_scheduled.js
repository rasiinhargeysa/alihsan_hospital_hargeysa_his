frappe.pages['admission-scheduled'].on_page_load = function(wrapper) {
	new IPD(wrapper)
}

IPD = Class.extend(
	{
		init: function(wrapper){
			this.page = frappe.ui.make_app_page({
				parent : wrapper,
				title: "Admission Scheduled",
				single_column : true
			});
			this.groupbyD = []
			this.currDate = frappe.datetime.get_today()
			this.make()
			this.setupdata_table()
			this.make_grouping_btn()
			let myf_ads = this

			// remove any old listener first so reloads don't stack handlers
			frappe.realtime.off('inp_update')
			frappe.realtime.on('inp_update', () => {
				myf_ads.setupdata_table()
			})
		},

		make: function(){
			let me_s = this
			$(frappe.render_template(frappe.dashbard_page.body, me_s)).appendTo(me_s.page.main)
		},

		// Button is attached to THIS page only (not the global .page-head)
		make_grouping_btn: function(){
			this.page.set_primary_action('Add New', () => add_inpatient())
		},

		setupdata_table: function(gr_ref){
			let me = this
			frappe.db.get_list('Inpatient Record', {
				fields: ['name','patient','patient_name','room','type','status','scheduled_date','admission_practitioner','diagnose','sales_invoice'],
				filters: {
					status: 'Admission Scheduled'
				},
				limit : 1000
			}).then(tbldata => {

				let columns = [
					{title:"PID", field:"patient", headerFilter:"input"},
					{title:"Patient Name", field:"patient_name", headerFilter:"input"},
					{title:"Date", field:"scheduled_date", headerFilter:"input"},
					{title:"Doctor Name", field:"admission_practitioner", headerFilter:"input"},
					{title:"Type", field:"type", headerFilter:"input"},
					{title:"Status", field:"status", headerFilter:"input"},
					{title:"Diagnosis", field:"diagnose", headerFilter:"input"},
					{title:"Action", field:"action", hozAlign:"center", formatter:"html"},
				]

				let new_data_ad_s = []
				tbldata.forEach(row => {
					row['action'] = `
						<button class='btn btn-primary ml-2' onclick="admit('${row.name}','${row.patient}', '${row.admission_practitioner}')"> Admit</button>
						<button class='btn btn-danger ml-2' onclick="cancel_admision('${row.name}','${row.patient}')"> Cancel</button>
					`
					new_data_ad_s.push(row)
				})

				me.table = new Tabulator("#ad_sche", {
					layout:"fitDataFill",
					rowHeight:30,
					groupStartOpen:false,
					printAsHtml:true,
					printFooter:"<h2>Example Table Footer<h2>",
					groupHeader:function(value, count, data, group){
						return value + "<span style=' margin-left:0px;'>(" + count + "   )</span>";
					},
					groupToggleElement:"header",
					textDirection: frappe.utils.is_rtl() ? "rtl" : "ltr",
					columns: columns,
					data: new_data_ad_s
				});
			});
		},
	},
)

let ScheduleAd = `

<div class="container">
<div class="row">

<div id="ad_sche" style = "min-width : 100%"></div>

</div>

</div>

`
frappe.dashbard_page = {
	body : ScheduleAd
}

formatter = function(cell, formatterParams, onRendered){
	return frappe.datetime.prettyDate(cell.getValue(), 1)
}

function cancel_admision(inpatient_record, patient){
	frappe.confirm('Are you sure you want to Cancel?',
		() => {
			frappe.call({
				method: 'his.api.admission_schd.cancel_admision',
				args:{
					"inp_doc": inpatient_record,
				},
				callback: function(data) {
					frappe.msgprint("Cancelled Successfully")
					location.reload();
				}
			})
		}, () => {
			// No selected
		})
}

function admit(inpatient_record, patient, practitioner, type){

	let d = new frappe.ui.Dialog({
		title: 'Enter details',
		fields: [
			{fieldtype: 'Currency', label: 'Rate', fieldname: 'rate'},
			{fieldtype: 'Link', label: 'Type', fieldname: 'type', options: 'Inpatient Type', reqd: 1, default: "IPD"},
			{fieldtype: 'Link', label: 'Room', fieldname: 'room', options: 'Healthcare Service Unit Type', reqd: 1},
			{fieldtype: 'Link', label: 'Bed', fieldname: 'bed', options: 'Healthcare Service Unit', reqd: 1,
				onchange: function() {
					let room = d.fields_dict['room'].get_value();
					if (room) {
						frappe.db.get_value('Healthcare Service Unit Type', room, 'rate')
							.then(r => {
								d.set_value('bed_amount', r.message.rate || 0);
								d.set_value('paid_amount', r.message.rate || 0);
							});
					} else {
						d.set_value('bed_amount', 0);
						d.set_value('paid_amount', 0);
					}
				}
			},
			{fieldtype: 'Currency', label: 'Amount', fieldname: 'bed_amount', read_only: 1, depends_on: 'eval:doc.bed'},
			{fieldtype: 'Currency', label: 'Discount Amount', fieldname: 'discount', read_only: 0, depends_on: 'eval:doc.bed',
				onchange: function() {
					let amount = d.get_value('bed_amount') || 0;
					let discount = d.get_value('discount') || 0;
					d.set_value('paid_amount', amount - discount);
				}
			},
			{fieldtype: 'Currency', label: 'Paid Amount', fieldname: 'paid_amount', read_only: 0, depends_on: 'eval:doc.bed'},
			{fieldtype: 'Link', label: 'Additional Bed', fieldname: 'bed2', options: 'Healthcare Service Unit', reqd: 0, "hidden": 1},
			{fieldtype: 'Datetime', label: 'Check In', fieldname: 'check_in', reqd: 1, default: frappe.datetime.now_datetime()},
			{fieldtype: 'Check', label: 'Bill to Insurance', fieldname: 'is_insurance', reqd: 0},
			{fieldtype: 'Link', label: 'Insurance', fieldname: 'insurance', reqd: 0, options: "Customer",
				depends_on: "eval:(doc.is_insurance == 1)",
				mandatory_depends_on: "eval:(doc.is_insurance == 1)",
				get_query: function() {
					return {
						query: "his.api.dp_drug_pr_link_query.insurance",
					};
				},
			},
			{fieldtype: 'Data', label: 'Comments', fieldname: 'comment', read_only: 0},
		],
		primary_action_label: 'Submit',
		primary_action(values) {
			// note: the amount field is "bed_amount" (was values.amount, which was always undefined)
			admit_p(inpatient_record, values.bed, values.bed_amount, values.discount, values.paid_amount, patient, values.is_insurance, values.insurance, practitioner, values.type, values.comment, values.check_in)
			d.hide();
		}
	});

	d.fields_dict['room'].get_query = function() {
		let rate = d.get_value('rate');

		let filters = {
			'inpatient_occupancy': 1,
			'Type': "IPD"
		};

		if (rate) {
			filters.rate = rate;
		}

		return { filters: filters };
	};

	d.fields_dict['bed'].get_query = function(){
		return {
			filters: {
				'inpatient_occupancy': 1,
				'service_unit_type': d.get_value('room'),
				"occupancy_status": "Vacant"
			}
		};
	};

	d.show();
}

function admit_p(inpatient_record, bed, amount, discount, paid_amount, patient_name, is_insurance, insurance, practitioner, type, comment, check_in) {
	frappe.call({
		method: 'his.api.admit.admit_p',
		args: {
			"inp_doc": inpatient_record,
			'service_unit': bed,
			"patient": patient_name,
			"amount": amount,
			"paid_amount": paid_amount,
			"discount": discount,
			"is_insurance": is_insurance,
			"insurance": insurance,
			"comment": comment,
			"check_in": check_in
		},
		callback: function (data) {
			frappe.utils.play_sound("submit");

			frappe.show_alert({
				message: __('You have Admitted Patient Successfully'),
				indicator: 'green',
			}, 5);

			// Sales Invoice name returned from the backend
			let sales_invoice_name = data.message;

			frappe.utils.print("Sales Invoice", sales_invoice_name, "Sales Inv", "logo");
		}
	});
}

function add_inpatient(){
	let d = new frappe.ui.Dialog({
		title: 'Enter details',
		fields: [
			{
				label: 'Patient',
				fieldname: 'patient',
				fieldtype: 'Link',
				options: 'Patient',
				change: function () {
					frappe.call({
						method: 'frappe.client.get',
						args: {
							doctype: 'Patient',
							name: d.get_value("patient")
						},
						callback: function (data) {
							if (data && data.message) {
								d.set_value('patient_name', data.message.patient_name);
							}
						}
					});
				},
				reqd : 1,
			},
			{
				label: 'Patient Name',
				fieldname: 'patient_name',
				fieldtype: 'Data',
				reqd : 0,
				fetch_from : "patient.first_name",
			},
			{
				label: 'Practitioner',
				fieldname: 'practitioner',
				fieldtype: 'Link',
				options: 'Healthcare Practitioner',
				reqd : 1,
			},
			{
				label: 'Diagnosis',
				fieldname: 'diagnosis',
				fieldtype: 'Data',
				reqd : 0,
			},
		],
		primary_action_label: 'Submit',
		primary_action(values) {
			let args = {
				patient: d.get_value("patient"),
				primary_practitioner: d.get_value("practitioner"),
				diagnosis: d.get_value('diagnosis'),
			}

			frappe.call({
				method: "his.api.admission_schd.schedule_inpatient",
				args: {
					args: args
				},
				callback: function(r) {
					window.location.reload();
					frappe.utils.play_sound("submit")

					frappe.show_alert({
						message: __('You have Referred Patient Successfully'),
						indicator: 'green',
					}, 5);
				}
			});
			d.hide();
		}
	});

	d.show();
}