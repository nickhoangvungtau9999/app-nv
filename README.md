# Casino Staff Management — Setup Guide



set "PATH=%CD%\node-v22.16.0-win-x64;%PATH%"
npm install
node server.js

## Cấu trúc thư mục

```
casino-app/
├── server.js          ← Entry point
├── package.json
├── .env               ← Tạo từ .env.example (bước 2)
├── db/
│   ├── init.js         ← Schema + tạo user mặc định
│   ├── constants.js     ← Thang cấp bậc (Position→Level), danh sách lỗi/hình phạt
│   ├── incidentAccess.js← Logic tính "ai là người cấp cao nhất trong 1 incident"
│   ├── importer.js     ← Parse Excel → SQLite (hỗ trợ file gộp nhiều sheet: data_excel.xlsx)
│   └── seed.js         ← Import file Excel ban đầu
├── routes/
│   ├── auth.js         ← /api/auth/*
│   ├── users.js        ← /api/users/*        (admin quản lý login account)
│   ├── employees.js    ← /api/employees/*    (gồm /:id/photo, /:id/comments)
│   ├── incidents.js    ← /api/incidents/*
│   ├── warnings.js     ← /api/warnings
│   ├── votes.js        ← /api/votes/*        (EOM voting + Promotion proposals)
│   └── import.js       ← /api/import/*
├── middleware/
│   └── auth.js
├── public/
│   └── index.html      ← Toàn bộ frontend
└── seed-files/         ← Tạo tay, bỏ file Excel vào đây
```

---

## Bước 1 — Cài dependencies

Mở Command Prompt trong thư mục `casino-app`:

```cmd
cd casino-app
npm install
```

---

## Bước 2 — Tạo file .env

Copy file `.env.example` thành `.env`, rồi sửa:

```env
PORT=3000
SESSION_SECRET=any-long-random-string-here
WEBHOOK_KEY=secret-key-for-power-automate

# Folder chứa ảnh nhân viên trên máy chạy server. Tên file PHẢI là EmployeeID
# (ví dụ 00154.jpg). Hỗ trợ .jpg .jpeg .png .webp
PHOTOS_DIR=C:\Photos\Staff
```

`WEBHOOK_KEY` là mật khẩu để Power Automate gửi data vào — đặt bất kỳ chuỗi nào, nhớ để dùng lại khi cấu hình Power Automate.

`PHOTOS_DIR` **phải cùng máy** với máy chạy `node server.js`, vì server đọc file ảnh trực tiếp từ ổ đĩa local qua đường dẫn này. Nếu chạy server trên máy khác với máy chứa ảnh, cần copy/share thư mục ảnh sang máy chạy server trước.

---

## Bước 3 — Import dữ liệu ban đầu

**Cách 1 (khuyến nghị): 1 file gộp** — copy `data_excel.xlsx` vào thư mục `seed-files`. Hệ thống tự nhận diện từng sheet theo tên:
- `Employee Info` → danh sách nhân viên (gồm Mentor id, Promotion Date, ADUser)
- `TG Transactions` → lịch sử công tác (bộ phận, vị trí theo thời gian)
- `CCTV Daily Record` → incidents
- `attendance log` → chuyên cần
- Các sheet chưa hỗ trợ (Disciplinary Matrix, Couple List, Exposure, Training Record) sẽ được bỏ qua và báo trong kết quả import.

**Cách 2: các file rời như cũ** — `EmployeeInfoReport.xlsx`, `CCTV_Daily_Record_*.xlsx`, `WarningReport_*.xlsx`, `Attendance_Log.xlsx` (nhận diện theo tên file).

Sau đó chạy:

```cmd
node db/seed.js
```

Import lại cùng file an toàn — nhân viên được cập nhật (upsert), incident / lịch sử công tác / chuyên cần chống trùng tự động.

---

## Bước 4 — Chạy server

```cmd
node server.js
```

Mở browser, vào `http://localhost:3000` — sau khi đăng nhập, trang mặc định là **Employees** (đã bỏ Dashboard).

**Tài khoản mặc định:**
- Admin: `admin` / `admin123`
- User:  `user`  / `user123` (chưa gắn nhân viên — xem Bước 5)

---

## Bước 5 — Tạo user cho từng Floater / Pit Manager / Supervisor...

Đăng nhập bằng **admin** → sidebar → **Users** → **+ New user** (hoặc bấm **⚡ Tạo account cho Floater+** để tự động tạo hết 1 lần, pass mặc định `1234`).

- Mỗi user phải gắn (link) với 1 **EmployeeID** thật trong hệ thống.
- Chỉ nhân viên cấp **Floater trở lên** mới hiện trong danh sách chọn (Dealer, Dealer Inspector không cần login).
- Sau khi gắn, hệ thống tự biết user này thuộc cấp bậc nào → dùng để quyết định họ được **action** (xử lý kỷ luật) ai trong mục Incidents, đề xuất Promotion cho ai.

### Phân quyền (role)

- **admin** (SM / SSM): full quyền — sửa mọi thông tin nhân viên, thêm nhân viên mới, duyệt kết quả EOM, duyệt/từ chối đề xuất Promotion, xem report & thống kê toàn bộ.
- **user** (PIT Manager / Floater): xử lý Incidents hàng ngày (xem & action), viết nhận xét hiệu suất nhân viên (tab Performance), vote Employee of the Month, đề xuất Promotion (PIT Manager cấp 4 trở lên).

### Logic xem & xử lý Incident (đã đổi)

- **Mọi user** (admin hoặc user thường) đều thấy **TOÀN BỘ** incident — không còn giới hạn theo cấp bậc khi xem.
- Khi **action** (gán lỗi + hình phạt) một case: bạn chỉ được chọn những nhân viên liên quan có **cấp bậc THẤP HƠN** cấp bậc của chính bạn. Nhân viên cấp bằng hoặc cao hơn bạn trong cùng case sẽ bị khóa (không tick được) — admin không bị giới hạn này.
- Ví dụ: case có 1 Dealer + 1 Floor Supervisor + 1 PIT Manager liên quan → PIT Manager action được cả Dealer và Floor Supervisor; Floor Supervisor chỉ action được Dealer; admin action được tất cả.

---

## Bước 6 — Quy trình xử lý 1 Incident

Trạng thái có 3 mức: **Pending → Reviewed → Action Taken**

1. User mở incident ra xem → bấm **"Mark reviewed"** → chuyển `Reviewed`.
2. Bấm **"Take action"** → modal hiện danh sách TẤT CẢ nhân viên liên quan đến incident đó (người cấp bằng/cao hơn bạn sẽ bị mờ, không tick được).
3. Tick chọn (có thể chọn 1, vài, hoặc tất cả) nhân viên bị xử lý trong số những người bạn được phép action.
4. Với mỗi người được chọn: chọn **Loại lỗi** (Table Monitoring, Table Error, Payment Error, Serious Violation, Procedure Violation, Attendance/Administration, Security Breach, Fail to Follow Grooming Standard, Minor Error, Other) và **Hình phạt** (Verbal AWR → Recording Purpose → Counseling → 1st WW → 2nd WW → Verbal Warning (HR) → Written Warning (HR) → Final WW (HR) → Dismissal) — độc lập, không bắt buộc theo cặp cố định.
5. Bấm Submit → incident chuyển `Action Taken`. Nếu hình phạt từ **Counseling trở lên**, hệ thống **tự động tạo 1 Warning** trong mục Warnings cho nhân viên đó.

---

## Nhận xét hiệu suất nhân viên (Performance)

Vào trang chi tiết 1 nhân viên → tab **Performance** → ai cũng viết nhận xét được (gắn tên người viết + thời gian). Chỉ tác giả hoặc admin mới xóa được nhận xét của mình.

---

## Employee of the Month (EOM)

Sidebar → **Employee of the Month**.

- Chỉ vote được cho nhân viên cấp **Dealer → Floor Supervisor (level 1-3)** — Floater trở lên là quản lý, không nằm trong danh sách vote.
- Mỗi user (PIT Manager/Floater) được **1 phiếu/tháng**, có thể đổi phiếu trước khi tháng kết thúc.
- Admin xem thống kê phiếu, bấm **"✓ Duyệt kết quả tháng này"** để chốt người thắng (luôn là người đang dẫn đầu phiếu).

---

## Promotion (Đề xuất thăng cấp)

Vào trang chi tiết 1 nhân viên → nút **📈 Đề xuất Promotion** (chỉ hiện nếu bạn ở cấp **PIT Manager trở lên VÀ** cấp bạn cao hơn nhân viên đó).

- Điền vị trí đề xuất (tùy chọn) + lý do → gửi đề xuất.
- Admin vào sidebar **Promotions** để duyệt (✓ Duyệt) hoặc từ chối (✕ Từ chối) từng đề xuất.

---

## Bước 7 — Cho user khác truy cập (LAN)

Cho đồng nghiệp mở browser, vào: `http://192.168.x.x:3000`
*(thay bằng IP thật của máy chạy server)*

Kiểm tra IP máy bạn: mở CMD → `ipconfig` → tìm dòng `IPv4 Address`

---

## Bước 8 — Chạy tự động khi Windows khởi động (tùy chọn)

Tạo file `start-casino.bat`:

```bat
@echo off
cd /d C:\casino-app
node server.js
```

Bỏ shortcut của file `.bat` vào:
`C:\Users\<tên-user>\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup`

---

## Cấu hình Power Automate (tự động nhận file từ SharePoint)

### Tạo Flow mới trong Power Automate

**Trigger:** `When a file is created (properties only)` — SharePoint
→ Chọn Site và Library nơi team upload file CCTV

**Action 1:** `Get file content` — SharePoint
→ File identifier: `ID` từ trigger

**Action 2:** `HTTP`
- Method: `POST`
- URI: `http://192.168.x.x:3000/api/import/webhook-file`
- Headers:
  ```
  x-api-key: (WEBHOOK_KEY bạn đặt trong .env)
  x-filename: (File name từ trigger)
  Content-Type: application/octet-stream
  ```
- Body: `File Content` từ Action 1

### Kết quả

Khi ai đó upload `CCTV_Daily_Record_20260620.xlsx` lên SharePoint folder:
1. Power Automate phát hiện trong vòng vài phút
2. Gửi file sang server của bạn
3. Server tự parse, import các rows mới vào database
4. User liên quan mở web → thấy incident mới với status "Pending"

---

## Quản lý user / đổi mật khẩu

Dùng UI: đăng nhập **admin** → **Users** → Edit (nhập password mới) hoặc Delete.
Không cần chạy lệnh CMD thủ công nữa.

---

## Import thủ công từ web (không cần Power Automate)

Đăng nhập bằng tài khoản **admin** → sidebar → **Import Data**
→ Kéo thả hoặc chọn file Excel → tự động detect loại (CCTV / Employee / Warning)

---

## Trang chi tiết nhân viên

Bấm vào 1 dòng trong **Employees** để mở trang chi tiết, gồm:
- **Thông tin cơ bản** (admin sửa được, gồm cả Promotion date và AD User) + ảnh nhân viên
- Tab **Incidents / Warnings** như cũ
- Tab **Training** — hồ sơ đào tạo (game/kỹ năng, ngày hoàn thành, ghi chú); ai cũng thêm được, chỉ tác giả hoặc admin xóa được
- Tab **Awards** — khen thưởng (tên giải thưởng, ngày, lý do); ai cũng thêm được, chỉ tác giả hoặc admin xóa được
- Tab **Lịch sử công tác** — timeline toàn bộ quá trình làm việc tại công ty (ngày hiệu lực → bộ phận → vị trí → loại thay đổi: Begin / Transfer / Promotion / New Contract / Rehired / Resignation), lấy từ sheet `TG Transactions`
- Tab **Performance** — ai cũng viết nhận xét được, chỉ tác giả hoặc admin xóa được

## Sửa thông tin nhân viên

Đăng nhập **admin** → vào trang chi tiết 1 nhân viên (bấm vào dòng đó trong **Employees**) → nút **✎ Edit** ở góc phải khung thông tin.

---

## Lưu ý bảo mật

- Thay `SESSION_SECRET` và `WEBHOOK_KEY` trong `.env` trước khi dùng thật
- File `casino.db` chứa toàn bộ data — backup thường xuyên
- Chỉ dùng trên LAN nội bộ, không expose ra internet
- `PHOTOS_DIR` chỉ nên chứa ảnh nhân viên, server có quyền đọc (không cần quyền viết) thư mục này

## Cập nhật phân quyền (casino-app16)

- **Xóa nhân viên (admin):** trước khi xóa, hệ thống gọi `GET /api/employees/:id/delete-impact` và hiện cảnh báo liệt kê cụ thể số lượng dữ liệu liên quan sẽ bị xóa vĩnh viễn (CCTV reports, warnings, work history, training, awards, performance, couple list, exposure time, chấm công, phiếu bầu), số nhân viên bị gỡ mentor, và tài khoản đăng nhập liên kết (chỉ bị gỡ, không xóa).
- **Performance:** chỉ được viết nhận xét cho nhân viên có **level thấp hơn** level của mình (admin không giới hạn). Người dưới hoặc ngang level chỉ xem.
- **Sửa nhận xét Performance:** CHỈ tác giả mới sửa được nhận xét của chính mình (kể cả admin cũng chỉ sửa được cái mình viết). Xóa: tác giả hoặc admin.
- **Training / Awards / Couple List / Exposure Time:** level **5 (Casino Shift Manager) trở lên** hoặc admin mới được thêm / sửa / xóa / import. Dưới level 5 chỉ xem (form bị ẩn, thay bằng thông báo 🔒).
- **Import Data:** mở cho level 5+ (trước đây chỉ admin) — menu "Import Data" hiện với SM trở lên, các mục admin khác (Users, Settings) vẫn ẩn.
- Endpoint mới: `PUT /comments/:id`, `PUT /training/:id`, `PUT /awards/:id`, `PUT /couples/:id` (đổi loại quan hệ/ghi chú), `PUT /exposure/:id`, `GET /:id/delete-impact`.

## casino-app16b — đổi tên & xác nhận phân quyền login

- Trang **Incidents** đổi tên hiển thị thành **CCTV Report** (menu, tiêu đề trang, toast, badge, My Group, Settings, các nhãn liên quan). ID/route/API giữ nguyên (`/api/incidents`, `section-incidents`...) nên không ảnh hưởng dữ liệu và code cũ.
- Xác nhận rule tạo user: chỉ nhân viên từ **Floater (level 3)** trở lên mới được cấp tài khoản (`MIN_LOGIN_LEVEL = 3`) — Supervisor/Dealer Inspector (level 2) trở xuống bị chặn ở cả danh sách eligible, bulk-create và create/update user.

## casino-app16c — Warning từ CCTV Report + ma trận hiệu lực

- **None / Spoken** → KHÔNG tính là warning. **Comment trở lên** (Comment, Counselling, 1 Written Warning, 2 Written Warning, Final Written Warning, Dismissal) → tính là warning, tự động đẩy vào tab **Warnings** kèm đầy đủ chi tiết CCTV report gốc (ngày xảy ra, location/sublocation, narrative, penalty, remark người ra quyết định) để sau này biết vì sao bị warning mà không cần tra lại incident gốc.
- **Ma trận số ngày hiệu lực** theo mức Penalty — cấu hình tại Settings → Cảnh báo CCTV Reports → "Số ngày hiệu lực của Warning" (mặc định: Comment 90 ngày, Counselling 180, 1 Written Warning 180, 2 Written Warning 270, Final Written Warning 365, Dismissal = không áp dụng). Mốc tính là **ngày ra quyết định** (hôm nay), lưu vào `warnings.active_until`.
- **Nhắc escalate:** khi mở modal "Take action" cho 1 CCTV report, nếu nhân viên liên quan đang có **bất kỳ warning nào còn hiệu lực** (không cần cùng loại lỗi), hệ thống hiện banner cảnh báo (mức penalty, ngày hết hạn, CCTV report nguồn) ngay trong dòng của nhân viên đó. Đây chỉ là gợi ý — **người dùng vẫn tự chọn loại action và tự viết remark**, hệ thống không tự động escalate.
- Mỗi action giờ có thêm ô **Remark** (không bắt buộc) — nên dùng để ghi rõ lý do khi chọn action cao hơn do warning cũ chưa hết hạn.
- Tab Warnings (cả trang tổng và trong hồ sơ nhân viên) hiển thị badge **"Còn hiệu lực đến..."** / **"Hết hiệu lực..."**.
- Endpoint mới: `GET /api/incidents/active-warnings?employee_ids=...`. Cột mới: `warnings.penalty/gaming_date/sublocation/narrative/remark/active_until`, `incident_actions.remark`. Settings key mới: `warning.duration.*`.
