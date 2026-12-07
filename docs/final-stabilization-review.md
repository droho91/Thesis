# Ổn định hệ thống và truy vết kết quả luận án

Evidence V6 yêu cầu kết quả `tests.lending.degradedRepayment` qua cùng bộ kiểm tra khi thu thập và khi xác minh. Bundle V4 và V5 chỉ được đọc theo quy tắc lịch sử. Các số liệu 143/274/55 ở mục D thuộc lượt ổn định `4d864a5` (V5). Kết quả V6 được ghi trong mục bàn giao của báo cáo sau khi hoàn tất lượt xác minh độc lập.

## A. Tóm tắt

Mốc `thesis-final` (`5d7c087`) đã có evidence Besu cho vòng đời khoản vay, timeout, QBFT và benchmark. Bản ổn định xử lý thêm trạng thái Bank B khi ngừng ra block, dữ liệu tài chính không đọc được, khởi động backend khi Bank A mất kết nối, dư nợ tổng hợp do làm tròn và việc đối chiếu log phục hồi relay. Bộ evidence mới cần được xác minh trên chính commit dùng để chạy thực nghiệm. Hồ sơ kết quả của lượt chạy được lưu cùng evidence để commit kiểm chứng giữ nguyên.

## B. Các phát hiện

| ID | Mức | Hành vi ban đầu và cách tái hiện | Sửa và kiểm chứng |
| --- | --- | --- | --- |
| STA-01 | P0 | Bank B trả lời truy vấn RPC nhưng ngừng tạo block. API báo sẵn sàng trả nợ sau khi đọc thành công. | Theo dõi tiến triển đầu block, phân biệt chưa quan sát, đang tạo block, đã ngừng và mất RPC. Kiểm thử chuyển trạng thái trong `ui-read-model-lifecycle.test.mjs` và luồng Max trong Playwright. |
| STA-02 | P0 | Khi RPC Bank A hoặc định giá hỏng, giá trị mặc định `0` được hiển thị như số dư hoặc giá trị tài sản thực. | Dùng `null` xuyên suốt API và UI, hiển thị `Unavailable`, giữ số 0 thực và chặn vay khi thiếu định giá. Kiểm thử service và browser bao gồm cả phục hồi. |
| STA-03 | P0 | Khởi động hoặc khởi động lại khi Bank A mất kết nối. Preflight đợi cả hai chain và runtime chờ relay trước khi trả nợ. | `startInstitutionalUi` preflight Bank B. `InstitutionalDemoRuntime` xác minh Bank B và mở journal trước, khởi tạo relay có giãn cách trong nền. Kiểm thử chain, signer, bytecode, lỗi relay, khởi động lại và mất quorum. |
| STA-04 | P0/P1 | Hai khoản `10 ether + 1 wei` tích lũy lãi 50% trong một năm. Tổng nợ còn 1 wei khi debt share đã về 0. | Đối soát lúc đóng khoản cuối, dùng dự phòng trước. Fuzz test tất toán hoặc thanh lý khoản cuối, với và không có dự phòng. Test xóa nợ xác nhận phần làm tròn không tính là nợ xấu. |
| STA-05 | P1 | Khi công việc đã hoàn tất trên chain nhưng journal thiếu hash, relay chọn log khớp đầu tiên. | Yêu cầu log duy nhất khớp gateway, message, chain và phạm vi block. Khi lấy proof cho evidence, nối giao dịch và checkpoint với log trước khi ghi nhận. Test log mơ hồ và giao dịch sai đích. |
| STA-06 | P1 | Kết quả corpus MPT chỉ xuất hiện bên trong suite service trên CI. | Thêm bước CI có tên riêng, giữ nguyên corpus, verifier và các kết quả kỳ vọng. |

## C. Các tệp thay đổi

| Nhóm | Tệp và mục đích |
| --- | --- |
| Hợp đồng | `contracts/apps/PolicyControlledLendingPool.sol` đối soát làm tròn, giữ storage layout và thêm sự kiện kế toán. |
| API và UI | `scripts/ui/{read-model,serve,service}.mjs` thay đổi preflight, giới hạn thời gian đọc Bank A và xuất trạng thái trả nợ. `demo/{app,lending-domain,ui-presentation}.js` xử lý giá trị thiếu và điều kiện chặn hành động. |
| Runtime | `services/{institutional-demo-runtime,institutional-action-journal,institutional-durable-action-runtime}.mjs` tách khởi động và giữ nguyên giao dịch đã ký khi readiness tạm thời mất. `services/institutional-relay/ethers-lane-workflow.mjs` đối chiếu log và giao dịch phục hồi. |
| Evidence và CI | `scripts/verification/{institutional-integration,institutional-evidence,evidence-environment}.mjs` nối kịch bản bổ sung với trình tạo và xác minh evidence. `scripts/verification/institutional-integration/degraded-repayment.mjs` chạy cô lập RPC và khôi phục kết nối. `.github/workflows/ci.yml` thêm kết quả MPT riêng. |
| Kiểm thử | `test/apps/{LendingValuation,PolicyControlledLendingPoolInvariant}.t.sol` kiểm chứng kế toán và thu hồi thế chấp. `test/services/{action-journal,ethers-lane-workflow,evidence-environment,institutional-degraded-startup,ui-read-model-lifecycle}.test.mjs` bao phủ journal, phục hồi, evidence và readiness. `playwright.config.mjs` và `test/ui/institutional-ui.spec.mjs` chạy luồng trả nợ đại diện ở 1100px và 1366px. |
| Tài liệu | `README.md` mô tả cách chạy và ý nghĩa trạng thái. Báo cáo này nối các tuyên bố với kiểm chứng và điều kiện sử dụng kết quả. |

## D. Kiểm chứng và nguồn kết quả

| Lệnh | Phạm vi | Kết quả đối chiếu |
| --- | --- | --- |
| `npm ci` | Cài qua lockfile | PASS. Log `.runtime/stabilization-npm-ci.log` |
| `npm run compile` | Biên dịch hợp đồng | PASS. Log `.runtime/stabilization-compile.log` |
| `npm test` | Chạy `test:contracts`, `test:services`, `test:ui` theo thứ tự. Đếm theo ba suite trong cùng lượt chạy. | PASS. 143 ca hợp đồng, 274 ca service, kiểm tra kết nối UI đạt. Log `.runtime/stabilization-npm-test.log` |
| `npm run test:browser` | Chromium, bốn kích thước desktop, có bố cục, khả năng tiếp cận và hành vi | PASS. 55 ca. Log `.runtime/stabilization-browser.log` |
| `npm run mpt:corpus:verify` | 5 vector tổng quát và 3 vector storage proof EIP-1186 | PASS. Log `.runtime/stabilization-mpt.log` |
| `npm run besu:generate` và `npm run check:besu-config` | Sinh và kiểm tra cấu hình cô lập | PASS. Log `.runtime/stabilization-besu-config.log` |
| `npm run security:test` | Chạy bộ kiểm soát bảo mật trong workflow evidence | `security-scenarios.json` trong bundle |
| `npm run institutional:evidence` và `npm run institutional:evidence:verify` | Thu thực nghiệm và xác minh commit, cấu hình, báo cáo và checksum ở worktree cô lập | `runtime-evidence-summary.json` và log xác minh cùng bundle |

Chỉ dùng trạng thái và số liệu đo trong log hoặc JSON gắn với commit. Con số từ bộ evidence lịch sử `5d7c087` tiếp tục dùng được khi mô tả riêng bản đó.

## E. Ma trận truy vết phục vụ luận án

| Mục tiêu | Cơ chế và nguồn | Phép kiểm tra | Vị trí kết quả |
| --- | --- | --- | --- |
| Xác minh tài sản liên chain | Checkpoint có quorum và MPT trong `contracts/gateway/` | Corpus dương và âm, proof được Besu sinh và gateway chấp nhận | Log MPT và `liveClientProofValidation` |
| Kế toán cho vay | Debt share, lãi, dư nợ tổng hợp và dự phòng trong lending pool | Fuzz/invariant, vòng đời 600 voucher và khoản vay 200, đối chiếu dòng token | Suite Solidity và `tests.lending` |
| Thực thi chính sách | Hợp đồng chính sách, định danh, timelock quản trị | Các ca từ chối quyền sai, giới hạn khoản vay, thu hồi và thanh lý | Suite Solidity và `security-scenarios.json` |
| Hoàn tiền và chống xử lý lặp | Gateway timeout với proof chứng minh receipt vắng mặt | Đối chiếu tài sản hoàn, voucher và giao dịch sau nhiều lần relay | `tests.timeoutRefund` |
| Phục hồi và tách phụ thuộc trả nợ | Action journal, relay journal, hai đường khởi tạo local và liên chain | Khởi động lại khi mất RPC Bank A, trả nợ lúc oracle quá hạn, replay cùng hash, rút thế chấp, chuyển mới khi RPC phục hồi | Service, browser, `tests.engineReloadRecovery` và `tests.lending.degradedRepayment` |
| Khả dụng QBFT | Bốn validator mỗi chain và mốc đo sau khi dừng validator | Quan sát tiến triển khi mất một validator và sau phục hồi | `besu-qbft-fault-report.json` |
| Độ trễ chuyển voucher | Đo thời gian sau khi giao dịch nguồn vào block đến khi hoàn tất | Bộ benchmark trước kịch bản mất RPC; ngưỡng P95 cấu hình là 45.000 ms | `benchmark` trong integration report |

## F. Giới hạn và điều kiện triển khai

- Liveness dựa trên tiến triển quan sát được từ RPC. Một giao dịch vẫn có thể lỗi vì chính sách, biến động trạng thái hoặc gián đoạn mạng sau khi kiểm tra.
- Kịch bản mất Bank A chặn RPC từ góc nhìn backend qua proxy loopback. Thí nghiệm QBFT dừng validator đo lỗi khả dụng trong cấu hình kiểm thử. Kết quả của hai kịch bản áp dụng cho hai mô hình lỗi đó.
- Khoản đang chờ có cùng signer và chain tiếp tục được journal chặn khi trạng thái chưa rõ. Giá trị nonce và raw transaction giữ theo bản ghi đã lưu.
- Tổng nợ và tổng số dư từng người có thể lệch do phép làm tròn ở các thời điểm khác nhau. Các test xác minh đóng sổ, bảo toàn dòng tiền và cơ chế dự phòng. Chưa có chứng minh sai số toàn cục cho mọi chuỗi lịch sử tích lũy.
- Bytecode lending pool đã thay đổi và bổ sung sự kiện ABI. Thí nghiệm mới cần deployment mới. Với deployment đang có vị thế, chuyển dữ liệu và tất toán vị thế là công việc riêng.

## G. Điều kiện chốt bản nộp

| Hạng mục | Điều kiện GO |
| --- | --- |
| Tính đúng của mã nguồn | Các ca hồi quy readiness, dữ liệu thiếu, journal và kế toán đều đạt. |
| Kiểm chứng tự động | Các nhóm lệnh ở mục D đạt trên commit dự kiến nộp. |
| Triển khai live | Kịch bản Besu trên deployment mới kết thúc thành công, gồm phần trả nợ khi mất RPC Bank A. |
| Evidence học thuật | Verifier xác nhận đúng commit, cấu hình và checksum. Chỉ báo cáo những quan sát thực tế trong bundle. |
| Bản nộp luận án | Commit và bộ evidence trùng nhau, các tuyên bố của báo cáo nằm trong phạm vi ma trận trên. |

Hạng mục thiếu kết quả kiểm chứng được đánh giá **CONDITIONAL GO** và phải ghi rõ điều kiện còn thiếu. Một lỗi tái hiện được hoặc thất bại kiểm chứng áp dụng cho phạm vi bản nộp được đánh giá **NO-GO** đến khi khắc phục.

## H. Bàn giao cuối cùng — GO

Mã nguồn kiểm chứng là commit `29085003bc53e0afc67f46cef58509627c38f7cf` (xem ZIP mã nguồn). Mục này được ghi sau khi kết thúc lượt chạy. V5 tại `4d864a5` và `5d7c087` là các mốc lịch sử. Bộ bàn giao dùng evidence V6 tạo mới cho commit trên.

Lượt thử trên revision trước phát hiện checkout Windows đổi ba tệp MPT sinh tự động sang CRLF. Commit cuối cố định LF cho ba tệp để kiểm tra byte tái lập trên Windows. Bảng dưới đây ghi riêng kết quả chạy lại trên revision cuối.

| Kiểm chứng | Kết quả thực tế |
| --- | --- |
| Cài dependency và biên dịch | PASS. `npm ci` và `npm run compile` trên worktree sạch. |
| Hợp đồng, service và UI | PASS. 143 ca Solidity, 275 ca service, kiểm tra wiring UI đạt. |
| Trình duyệt | PASS. 55 ca Playwright. |
| MPT và cấu hình Besu | PASS. Corpus, sinh cấu hình và kiểm tra cấu hình đều đạt. |
| Bảo mật | PASS. 14/14 ca trong workflow Besu. |
| Besu live và kiểm tra provenance | PASS. 100 mẫu, 5 proof được chấp nhận, 4/4 checksum. |

P95 từ khi giao dịch nguồn được đưa vào block đến khi hoàn tất là **31219 ms**, ngưỡng **45000 ms**. P95 đầu cuối là **41602 ms**. Khi ngắt RPC Bank A, Bank B trả nợ một phần rồi tất toán sau khi mở lại runtime và dùng journal cũ. Dư nợ và debt share cuối kỳ đều là 0. Bank B tiến từ block 1657 đến 1661 trong hai lần quan sát. Sau khi nối lại RPC Bank A, giao dịch chuyển liên chain mới có xác nhận. Mỗi chain tạo thêm ba block trong phép thử QBFT sau khi dừng một validator.

Lượt thực nghiệm bắt đầu `2026-12-07T06:23:21.063Z` và kết thúc `2026-12-07T07:51:24.134Z` (UTC). Chi tiết từng lệnh, phiên bản dependency, checksum và cấu hình nằm trong `handoff.json`, `reports/` và `logs/` của bundle. Quyết định **GO** cho bản nộp và mô hình kiểm chứng đã mô tả. Phạm vi kiểm chứng là deployment Besu cô lập. Các giới hạn vận hành và kế toán ở mục F tiếp tục áp dụng.

Kiểm tra dependency production trả mã 1 và ghi 2 mục mức cao qua `ethers`/`ws`. Luồng RPC Besu thử nghiệm dùng HTTP. Chi tiết giữ ở `logs/production-audit.json`.
