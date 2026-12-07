| Lệnh | Tác dụng |
| --- | --- |
| `node --version` | Kiểm tra Node.js từ 22. |
| `docker compose version` | Kiểm tra Docker Desktop và Compose. |
| `npm ci` | Cài dependency theo lockfile. |
| `npm run demo:start` | Khởi động chain, deploy, cấu hình governance và chạy UI tại http://127.0.0.1:5173. |
| `npm run demo:ui` | Chạy UI với deployment hiện có. |
| `npm run demo:prepare` | Chuẩn bị chain và hợp đồng, chưa mở UI. |
| `npm run demo:doctor` | Kiểm tra điều kiện chạy demo. |
| `npm run besu:health` | Kiểm tra validator, peer và block. |
| `npm run besu:up` | Khởi động các node Besu. |
| `docker compose -f networks/besu/docker-compose.yml stop` | Dừng node, giữ dữ liệu. |
| `npm run demo:reset` | Xóa chain, lịch sử demo và tạo lại deployment; giữ Evidence, dừng UI trước. |
| `npm run compile` | Biên dịch hợp đồng. |
| `npm test` | Test hợp đồng, service và liên kết thành phần UI; bao gồm invariant. |
| `npm run test:browser` | Test UI desktop, không chụp ảnh. |
| `npx playwright install chromium` | Cài browser kiểm thử nếu chưa có Chromium hoặc Edge. |
| `npm run institutional:integration` | Kiểm tra vòng đời khoản vay và hoàn tiền liên chain trên deployment kiểm thử với vị thế vay trống. |
| `npm run institutional:governance` | Hoàn tất chuyển quyền sang timelock. |
| `npm run security:test` | Test các tình huống bảo mật. |
| `npm run mpt:corpus:verify` | Xác minh dữ liệu proof kiểm thử. |
| `npm run institutional:evidence` | Kiểm chứng trên hai chain cô lập và cập nhật mục Evidence. |
| `npm run institutional:evidence:verify` | Xác minh dữ liệu Evidence. |
| `npm run clean` | Dọn ảnh, tệp thử và cache test; giữ chain, khóa và journal. |

## Trả nợ khi kết nối liên chain gián đoạn

`npm run demo:ui` khởi tạo phần xử lý Bank B từ deployment hiện có. Backend xác minh chain ID, địa chỉ signer khách hàng, bytecode tại các địa chỉ triển khai và mở journal giao dịch trước khi nhận yêu cầu. Attestor và relay khởi tạo riêng, với lần thử lại tự động nếu Bank A hoặc dịch vụ liên chain tạm thời không truy cập được. `npm run demo:start` vẫn chuẩn bị cả hai chain và governance cho một deployment mới.

`repaymentReady` yêu cầu quan sát Bank B tạo thêm block. UI cảnh báo khi chưa quan sát được tiến triển, RPC mất kết nối hoặc quá 15 giây kể từ tiến triển gần nhất. Đây là tín hiệu vận hành. Hợp đồng vẫn kiểm tra khoản nợ, số tiền, quyền thực thi và các điều kiện tích lũy lãi. Mỗi bộ giao dịch chờ trên cùng signer vẫn được journal bảo vệ. Trả nợ Bank B có thể tiếp tục trong lúc một yêu cầu chuyển đi từ Bank A đang chờ khôi phục.

API dùng `null` cho số dư và định giá chưa đọc được. UI hiển thị `Unavailable` cho giá trị này và hiển thị `0` cho số dư thực bằng 0. Định giá quá hạn chặn vay mới. Hợp đồng cho phép trả nợ và rút thế chấp khi hết nợ mà không cần định giá, theo các kiểm tra chính sách và quyền hiện có.

Lending pool tính khoản trả theo phần nợ thực sự giảm sau khi làm tròn debt share. Khi debt share tổng hợp về 0, phần dư kế toán do làm tròn được đối soát với dự phòng trước, sau đó mới giảm phần tài sản thuộc bên cấp thanh khoản. Sự kiện `DebtRoundingReconciled` ghi riêng khoản điều chỉnh này. Cần triển khai lại lending pool để áp dụng bytecode đã sửa. Bộ evidence dùng cho luận án phải gắn với commit và deployment được đo.

## Phạm vi kiểm thử giao diện

| Browser project | Nội dung |
| --- | --- |
| `laptop-1100` | Bố cục, khả năng tiếp cận, `@compact` và luồng `@repayment` khi kết nối suy giảm. |
| `desktop-1366` | Bố cục, khả năng tiếp cận và các ca `@behavior`, gồm luồng `@repayment`. |
| `desktop-1600`, `desktop-1920` | Bố cục và khả năng tiếp cận. |

CI chạy `mpt:corpus:verify` ở bước có tên riêng. Workflow evidence Besu được chạy thủ công trên môi trường cô lập và yêu cầu cây làm việc Git sạch. Thực nghiệm mất kết nối Bank A được chạy sau khi lấy mẫu benchmark và kiểm tra giao dịch trả nợ, khởi động lại backend, oracle quá hạn và phục hồi chuyển liên chain. Chi tiết truy vết nằm trong [báo cáo ổn định kỹ thuật](docs/final-stabilization-review.md).
