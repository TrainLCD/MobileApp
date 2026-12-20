#pragma once
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct TrainLCDImuSession TrainLCDImuSession;
TrainLCDImuSession *trainlcd_imu_new(void);
char *trainlcd_imu_send(TrainLCDImuSession *session, const char *input);
// Borrowed for one synchronous call. The result has the same ownership as send.
char *trainlcd_imu_update(TrainLCDImuSession *session, const char *op,
                          const char *text, size_t text_length,
                          const double *fields, size_t count);
void trainlcd_imu_free_result(char *output);
void trainlcd_imu_free(TrainLCDImuSession *session);
#ifdef __cplusplus
}
#endif
