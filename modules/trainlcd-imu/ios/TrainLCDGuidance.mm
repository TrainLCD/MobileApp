#import <Foundation/Foundation.h>
#include "../cpp/Guidance.hpp"

@interface TrainLCDGuidanceLoader : NSObject
@end

@implementation TrainLCDGuidanceLoader
+ (void)load {
  trainlcd::registerGuidance();
}
@end
