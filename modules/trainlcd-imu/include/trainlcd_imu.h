#pragma once
#ifdef __cplusplus
extern "C" {
#endif
typedef struct TrainLCDImuSession TrainLCDImuSession;
TrainLCDImuSession *trainlcd_imu_new(void);
char *trainlcd_imu_send(TrainLCDImuSession *session, const char *input);
void trainlcd_imu_free_result(char *output);
void trainlcd_imu_free(TrainLCDImuSession *session);
#ifdef __cplusplus
}
#endif
