# Eng10 Lab — Kho đề & Luyện thi vào 10 Tiếng Anh (Cấu trúc 2025)

Ứng dụng web ôn thi Tuyển sinh vào lớp 10 môn Tiếng Anh theo cấu trúc **40 câu / 60 phút (11 dạng bài)**, tách 16 đề chuẩn hóa (**640 câu hỏi / 368 nhóm ngữ liệu + 24 ảnh biển báo/thông báo thật**) thành **11 kho dạng bài độc lập** để tự động lắp đề ngẫu nhiên thông minh mỗi ngày.

## Tính năng chính
- **Đăng nhập kép (Local & Supabase Cloud):** Hỗ trợ đăng nhập Email/Mật khẩu và **Google OAuth 1 chạm** khi kết nối Supabase; tự động chạy chế độ cục bộ (`data/db.json`) nếu chưa cấu hình `.env`.
- **Phân quyền rõ ràng (Admin / Học sinh):** Học sinh chỉ thấy bàn luyện đề, kho xem bài và lịch sử của riêng mình; Giáo viên Admin mới thấy tab **Nhập đề chuẩn hóa**, công cụ **Upload ảnh biển báo** và quyền xóa nhóm câu hỏi (được bảo vệ bằng RLS trên Supabase).
- **11 Kho Dạng Bài (640 câu từ 16 đề chuẩn 2025):** Phát âm (`<u>`), Trọng âm, Ngữ pháp/Từ vựng + Giao tiếp, Short Cloze (13–16), Ordering Pair (17–18), Long Cloze (19–24), Viết lại câu, Dựng câu, Biển báo/Thông báo (ảnh & khung chữ), Đọc hiểu (31–36), Removed Phrases chung A–D (37–40).
- **Lắp đề ngẫu nhiên thông minh + Tự lưu nháp (Auto-save):** Ưu tiên câu chưa làm → câu từng làm sai → ngẫu nhiên; tự lưu đáp án khi học sinh chọn để không mất bài khi tải lại trang.
- **Ôn câu từng làm sai & Chuỗi luyện tập 14 ngày:** Tự động gom các câu sai gần đây thành bài luyện riêng, phân tích độ chính xác theo 11 dạng bài.

## 1. Chạy cục bộ (Local Development)
```bash
npm install
npm run dev
```
Mở trình duyệt tại: **http://localhost:3000**

## 2. Kết nối Supabase (Database thật + Đăng nhập Google)
1. Tạo 1 project miễn phí tại [supabase.com](https://supabase.com).
2. Vào **SQL Editor**, chạy lần lượt 2 file:
   - `supabase/schema.sql` (tạo 6 bảng, trigger tạo profile tự động, RLS phân quyền Admin/Học sinh và bucket Storage `exam-media`).
   - `supabase/seed_questions.sql` (nạp toàn bộ 16 đề = 640 câu hỏi vào kho).
3. Tải thư mục `public/exam-media/*` lên bucket `exam-media` (hoặc giữ nguyên trong `public/exam-media/` khi deploy Vercel để ảnh phục vụ trực tiếp qua CDN của Vercel).
4. (Tùy chọn) Bật **Google** trong *Authentication → Providers*.
5. Copy `.env.example` thành `.env` và điền `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
6. Sau khi đăng ký tài khoản giáo viên đầu tiên, chạy lệnh sau trong SQL Editor để cấp quyền Admin:
   ```sql
   update public.profiles set role = 'admin' where email = 'email-cua-ban@gmail.com';
   ```

## 3. Deploy miễn phí lên Vercel
1. Đẩy thư mục `english10-practice` lên GitHub.
2. Import repo trên [vercel.com](https://vercel.com), thêm 2 biến môi trường `VITE_SUPABASE_URL` và `VITE_SUPABASE_ANON_KEY` rồi bấm **Deploy**.
