import ExcelJS from 'exceljs';

export type SampleWorkbookKind = 'transactions' | 'basic';

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function dmyDaysAgo(days: number): string {
  const iso = isoDaysAgo(days);
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export async function buildSampleWorkbookBuffer(kind: SampleWorkbookKind): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CafePulse';
  workbook.created = new Date();

  if (kind === 'basic') {
    const sheet = workbook.addWorksheet('Customer_List');
    sheet.columns = [
      { header: 'Customer_ID', key: 'id', width: 14 },
      { header: 'Guest_Name', key: 'name', width: 22 },
      { header: 'Phone', key: 'phone', width: 18 },
      { header: 'Birthday', key: 'birthday', width: 14 },
      { header: 'Email', key: 'email', width: 26 },
    ];
    sheet.getRow(1).font = { bold: true };

    sheet.addRows([
      {
        id: 'CUST-101',
        name: 'Meera Kapoor',
        phone: '9822001122',
        birthday: '1995-12-31',
        email: 'meera.kapoor@example.in',
      },
      {
        id: 'CUST-102',
        name: 'Kabir Singh',
        phone: '09833112233',
        birthday: '1992-07-08',
        email: 'kabir.s@example.in',
      },
      {
        id: 'CUST-103',
        name: 'Ananya Rao',
        phone: '+91 98450 67890',
        birthday: '14/08/1998',
        email: 'ananya.rao@example.in',
      },
      {
        id: 'CUST-104',
        name: 'Devansh Patel',
        phone: '9876501234',
        birthday: '1994-03-22',
        email: 'devansh@example.in',
      },
      {
        id: 'CUST-105',
        name: 'Riya Sen',
        phone: '9810099887',
        birthday: '1997-11-05',
        email: 'invalid-email-warning',
      },
      {
        id: 'CUST-ERR',
        name: 'Invalid Phone Sample',
        phone: '12345',
        birthday: '1990-01-01',
        email: '',
      },
    ]);

    const arr = await workbook.xlsx.writeBuffer();
    return Buffer.from(arr);
  }

  const sheet = workbook.addWorksheet('POS_Billing_Export');
  sheet.columns = [
    { header: 'Bill_No', key: 'billNo', width: 14 },
    { header: 'Customer_Name', key: 'name', width: 22 },
    { header: 'Mobile_Number', key: 'phone', width: 18 },
    { header: 'Bill_Date', key: 'date', width: 14 },
    { header: 'Net_Amount', key: 'amount', width: 14 },
    { header: 'Items', key: 'items', width: 34 },
    { header: 'Qty', key: 'qty', width: 8 },
    { header: 'DOB', key: 'dob', width: 14 },
    { header: 'Email', key: 'email', width: 24 },
  ];
  sheet.getRow(1).font = { bold: true };

  sheet.addRows([
    {
      billNo: 'INV-1001',
      name: 'Rahul Sharma',
      phone: '9876543210',
      date: isoDaysAgo(2),
      amount: '₹ 480.00',
      items: 'Cold Brew x1, Butter Croissant x1',
      qty: 2,
      dob: '1996-05-14',
      email: 'rahul.sharma@example.in',
    },
    {
      billNo: 'INV-1002',
      name: 'Rahul Sharma',
      phone: '9876543210',
      date: isoDaysAgo(5),
      amount: 620.5,
      items: 'Cappuccino x2, Almond Tart (1)',
      qty: 3,
      dob: '1996-05-14',
      email: 'rahul.sharma@example.in',
    },
    {
      billNo: 'INV-1003',
      name: 'Rahul Sharma',
      phone: '098765-43210',
      date: isoDaysAgo(9),
      amount: 'Rs. 1,450',
      items: 'Single Origin Beans 250g, Latte',
      qty: 2,
      dob: '1996-05-14',
      email: 'rahul.sharma@example.in',
    },
    {
      billNo: 'INV-1004',
      name: 'Priya Nair',
      phone: '09811122334',
      date: dmyDaysAgo(42),
      amount: 850,
      items: 'Matcha Latte x2, Avocado Toast',
      qty: 3,
      dob: '1998-09-21',
      email: 'priya.nair@example.in',
    },
    {
      billNo: 'INV-1005',
      name: 'Priya Nair',
      phone: '+919811122334',
      date: dmyDaysAgo(50),
      amount: 920,
      items: 'Iced Caramel Macchiato, Cheesecake',
      qty: 2,
      dob: '1998-09-21',
      email: 'priya.nair@example.in',
    },
    {
      billNo: 'INV-1006',
      name: 'Aman Verma',
      phone: '+91 99001 12233',
      date: isoDaysAgo(95),
      amount: 350,
      items: 'Double Espresso',
      qty: 1,
      dob: '',
      email: '',
    },
    {
      billNo: 'INV-1007',
      name: 'Meera Kapoor',
      phone: '9822001122',
      date: isoDaysAgo(3),
      amount: 540,
      items: 'Flat White, Blueberry Muffin',
      qty: 2,
      dob: '1995-12-31',
      email: 'meera.kapoor@example.in',
    },
    {
      billNo: 'INV-1008',
      name: 'Vikram Joshi',
      phone: '9844001122',
      date: isoDaysAgo(1),
      amount: 410,
      items: 'Pour Over V60',
      qty: 1,
      dob: '',
      email: 'not-a-valid-email',
    },
    // Intentional duplicate Bill_No to demonstrate validation preview deduplication
    {
      billNo: 'INV-1001',
      name: 'Rahul Sharma',
      phone: '9876543210',
      date: isoDaysAgo(2),
      amount: '₹ 480.00',
      items: 'Cold Brew x1',
      qty: 1,
      dob: '1996-05-14',
      email: 'rahul.sharma@example.in',
    },
    // Intentional error rows to demonstrate validation summary & issues CSV export
    {
      billNo: 'INV-ERR-1',
      name: 'Bad Phone Guest',
      phone: '12345',
      date: isoDaysAgo(1),
      amount: 300,
      items: 'Masala Chai',
      qty: 1,
      dob: '',
      email: '',
    },
    {
      billNo: 'INV-ERR-2',
      name: 'Refund Negative Row',
      phone: '9812345678',
      date: isoDaysAgo(1),
      amount: -150,
      items: 'Latte',
      qty: 1,
      dob: '',
      email: '',
    },
  ]);

  const arr = await workbook.xlsx.writeBuffer();
  return Buffer.from(arr);
}
